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
  const controls = document.getElementById('petControls');
  const playButton = controls.querySelector('[data-cmd="toggle"]');
  let hideControlsTimer = 0;
  const previewParams =
    typeof URLSearchParams === 'function' ? new URLSearchParams(window.location.search) : null;
  const isPreview = !!(previewParams && previewParams.get('preview') === '1');
  if (isPreview) document.body.classList.add('preview');
  let debugPanel = null;
  let debugTimer = 0;
  let debugInputs = null;
  let debugPose = null;

  // Character centre inside the original 88 × 120 layout. The window scene
  // is scaled by 4/3, so screen-space cursor coordinates are normalized back
  // into this layout before hit-testing.
  const SCENE_SCALE = 4 / 3;
  const CX = 44;
  const CY = 87;

  // Phase 2 部件热区：几何全部收敛在 pet-hit-zones.js 里，可单测。
  const ZONES = window.LumiPetHitZones || null;

  // 长按 / 凝视 / 部位反馈的输入阈值
  const LONG_PRESS_MS = 550;
  const LONG_PRESS_MAX_MOVE = 5;
  const STARE_HOLD_MS = 5000;
  const STARE_MOVE_EPS = 0.35;
  const STARE_COOLDOWN_MS = 45000;
  const PART_REACT_COOLDOWN_MS = 900;

  // Hysteresis for waking / falling asleep again
  const NEAR = 56;
  const FAR = 71;
  // Lumi only dozes off after two full minutes of being ignored. Leaving the
  // cursor, or pausing a song, should not put it to sleep right away.
  const SLEEP_DELAY = 120000;
  let systemDoubleClickDelay = 500;

  const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let reduceMotion = !!motionQuery?.matches;
  motionQuery?.addEventListener?.('change', (event) => {
    reduceMotion = event.matches;
    if (reduceMotion) {
      clearParticles();
      stopBlinking();
      stopNoteLoop();
    } else {
      startBlinking();
      startNoteLoop();
    }
  });

  const state = {
    playing: false,
    hasTrack: false,
    title: '',
    artist: '',
    awake: false,
    dancing: false,
    hovering: false,
    bubbleFlash: false,
    dragging: false,
    wild: false,
    snapLock: false,
    cursorWindow: { x: 0, y: 0 },
    // Start with the pointer assumed far away so the two-minute idle timer
    // can run before the first real cursor sample arrives.
    cursorLocal: { x: CX, y: CY - 400 },
    lastBeatAt: 0,
    hoverPart: null,
    coreHolding: false,
    petStrokeX: CX,
    longPressed: false,
    lastGestureEndAt: 0,
    stareSince: 0,
    stareLastX: CX,
    stareLastY: CY,
    stareCooldownUntil: 0,
    partReactAt: {},
    // Phase 7：真实音量与静音态（由 player:state 回传，滚轮时先本地乐观更新）。
    volume: 0.85,
    muted: false,
    volumePercent: 85,
    voiceEnabled: false,
  };

  let interactive = false;
  let wantInteractive = false;
  let sleepTimer = 0;
  let blinkTimer = 0;
  let noteTimer = 0;
  let press = null;
  let suppressClick = false;
  let clickTimer = 0;
  let longPressTimer = 0;
  let lastParticleAt = 0;
  let hintTimer = 0;
  let bubbleTimer = 0;
  let lastAnnouncedTrackKey = '';
  let hasInitialState = false;
  const transientTimers = new Set();

  // ------------------------------------------------------------- helpers

  const now = () => performance.now();
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  function motion(command, ...args) {
    try {
      return window.lumiMotion?.[command]?.(...args);
    } catch {
      /* expressive motion must never interrupt playback controls */
      return undefined;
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

  // Phase 3 台词系统直接订阅：window.addEventListener('lumi:pet-event', ...)
  function broadcastPetEvent(detail) {
    try {
      window.dispatchEvent(
        new CustomEvent('lumi:pet-event', {
          detail: { at: now(), ...detail },
        })
      );
    } catch {
      /* CustomEvent unavailable: 表现层永远不能影响控制逻辑 */
    }
  }

  function localFromClient(clientX, clientY) {
    const bounds = scene.getBoundingClientRect();
    return {
      x: (clientX - bounds.left) / SCENE_SCALE,
      y: (clientY - bounds.top) / SCENE_SCALE,
    };
  }

  function hitPart(point) {
    if (!ZONES) return null;
    try {
      return ZONES.hitPart(point);
    } catch {
      return null;
    }
  }

  function hitPartDetail(point) {
    if (!ZONES) return { part: null, side: null };
    try {
      return ZONES.hitPartDetail(point);
    } catch {
      return { part: null, side: null };
    }
  }

  // 仅角色、按下中的指针、快捷栏和气泡操作需要接收点击。
  function applyHitTest() {
    const p = state.cursorLocal;
    const overBody =
      insideBody(p) ||
      insideBody({ x: p.x, y: p.y + 9 }) ||
      !!hitPart(p) ||
      !!hitPart({ x: p.x, y: p.y + 9 });
    const overPanel = isPreview && pointInDebugPanel(state.cursorWindow);
    // Phase 3: a bubble with a quick-action button is clickable *only* while
    // the pointer hovers that button; plain text bubbles stay pass-through.
    const overBubbleAction = !!(
      window.lumiBubble &&
      typeof window.lumiBubble.hitTest === 'function' &&
      window.lumiBubble.hitTest(state.cursorWindow)
    );
    const { x, y } = state.cursorWindow;
    const overControls = !controls.hidden && controls.contains(document.elementFromPoint(x, y));
    wantInteractive = !document.hidden && !body.classList.contains('presence-asleep') &&
      (!!press || overBody || overPanel || overBubbleAction || overControls);
    setInteractive(wantInteractive);
  }

  function pointInDebugPanel(point) {
    if (!debugPanel || !point) return false;
    const rect = debugPanel.getBoundingClientRect();
    return (
      point.x >= rect.left &&
      point.x <= rect.right &&
      point.y >= rect.top &&
      point.y <= rect.bottom
    );
  }

  // Phase 3: all bubble rendering (typewriter, wrapping, mood dot, optional
  // action, speaking lights) lives in renderer/pet-bubble.js. These legacy
  // helpers stay as the snapshot / no-LumiSpeech compatibility facade.
  function hideTrackBubble() {
    window.clearTimeout(bubbleTimer);
    bubbleTimer = 0;
    state.bubbleFlash = false;
    setClass('hud-on', false);
    window.lumiBubble?.hide?.();
  }

  function showTrackBubble(title, ms = 2800) {
    if (!title) return;
    state.bubbleFlash = true;
    const shown = window.lumiBubble?.show?.(
      { id: 'track.' + title, scene: 'track_change', text: '♪ ' + title, mood: 'idle' },
      { holdMs: ms, allowSleeping: true }
    );
    if (!shown) {
      state.bubbleFlash = false;
      setClass('hud-on', false);
    }
  }

  function hideControls() {
    window.clearTimeout(hideControlsTimer);
    hideControlsTimer = 0;
    controls.hidden = true;
    applyHitTest();
  }

  function updateHudVisibility() {
    if (isPreview || state.snapLock) return;
    if (!state.awake || state.dragging || document.hidden || body.classList.contains('presence-asleep')) {
      hideControls();
      return;
    }
    const { x, y } = state.cursorWindow;
    const keyboard = document.hasFocus() &&
      (petWrap.matches(':focus-visible') || controls.querySelector(':focus-visible'));
    if (keyboard || state.hovering || (!controls.hidden && controls.contains(document.elementFromPoint(x, y)))) {
      window.clearTimeout(hideControlsTimer);
      hideControlsTimer = 0;
      controls.hidden = false;
    } else if (!controls.hidden && !hideControlsTimer) {
      // 从机器人移到按钮时经过透明间隙，保留短暂的操作窗口。
      hideControlsTimer = window.setTimeout(hideControls, 520);
    }
  }

  function syncPlaybackButton() {
    const label = state.playing ? '暂停' : '播放';
    playButton.title = state.title ? label + ' · ' + state.title : label;
    playButton.setAttribute('aria-label', label);
    playButton.querySelector('use').setAttribute('href', state.playing ? '#p-pause' : '#p-play');
  }

  function showFeedback(text) {
    window.lumiBubble?.show?.({ scene: 'control', text }, { instant: true, holdMs: 1900, allowSleeping: true });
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
    if (reduceMotion) return;
    for (let i = 0; i < count; i += 1) {
      schedule(() => spawnParticle(kind, true), i * 90);
    }
  }

  // ------------------------------------------------------------- face / pose

  // 轻量 saccade：把"匀速伺服贴光标"换成"阶跃微跳 + 停顿"。
  // 大位移（快速划过）仍然即时跟手；只有细小位移才做跳视，回到落点后停住。
  const gaze = { x: 0, y: 0, holdUntil: 0 };
  const GAZE_JUMP_MIN = 0.12;
  const GAZE_JUMP_MAX = 0.55;
  const GAZE_SNAP = 0.6;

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

    const targetX = dx * focus;
    const targetY = dy * focus;
    const at = now();
    const gapX = targetX - gaze.x;
    const gapY = targetY - gaze.y;
    const gap = Math.hypot(gapX, gapY);

    if (!responsive) {
      gaze.x = targetX;
      gaze.y = targetY;
      gaze.holdUntil = 0;
    } else if (gap >= GAZE_SNAP) {
      // 快速划过：跟手优先，一次贴到目标，再停顿一拍。
      gaze.x = targetX;
      gaze.y = targetY;
      gaze.holdUntil = at + 90 + Math.random() * 130;
    } else if (at >= gaze.holdUntil && gap > GAZE_JUMP_MIN * 0.5) {
      // 细小位移：一阶小跳，落点后保持不动，形成 saccade 的停顿感。
      const step = Math.min(GAZE_JUMP_MAX, Math.max(GAZE_JUMP_MIN, gap * 0.85));
      gaze.x += (gapX / gap) * step;
      gaze.y += (gapY / gap) * step;
      gaze.holdUntil = at + 140 + Math.random() * 300 / Math.max(0.4, focus + 0.25);
    }

    const gx = gaze.x;
    const gy = gaze.y;
    document.documentElement.style.setProperty('--eye-x', (gx * 5.2).toFixed(2) + 'px');
    document.documentElement.style.setProperty('--eye-y', (gy * 2.6).toFixed(2) + 'px');
    document.documentElement.style.setProperty('--lean', (gx * -1.2).toFixed(2) + 'deg');
    document.documentElement.style.setProperty('--head-tilt', (gx * 1.6).toFixed(2) + 'deg');
    document.documentElement.style.setProperty('--look-turn', (gx * (locked ? 15 : 11)).toFixed(2) + 'deg');
    document.documentElement.style.setProperty('--antenna-tilt', (gx * -3.2).toFixed(2) + 'deg');
    document.documentElement.style.setProperty('--head-rise', (clamp(gy, 0, 1) * 1.4).toFixed(2) + 'px');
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

  function setStatus(summary, detail) {
    petWrap.setAttribute('aria-description', detail || summary);
  }

  function trackStatus() {
    const title = state.title || '正在播放';
    const detail = state.artist ? `${title} · ${state.artist}` : title;
    setStatus('♪ ' + title, detail);
  }

  // ------------------------------------------------------------- state machine

  function goToSleep() {
    // 预览调试栏里始终保持清醒，避免调姿态时宠物正好睡过去。
    if (isPreview) return;
    // Phase 5：专注流程中保持清醒，否则面罩专注环与庆祝都会被 sleep 样式压掉。
    if (typeof p5 !== 'undefined' && focusHoldsPetAwake()) return;
    if (state.playing) return;
    state.awake = false;
    state.hovering = false;
    state.hoverPart = null;
    state.stareSince = 0;
    releaseCoreHold();
    hideTrackBubble();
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
    hideControls();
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
      speak('idle_wake', {});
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
    if (dancing) {
      cancelSleepTimer();
      // playing always keeps the pet awake and dancing
      if (!state.awake) {
        state.awake = true;
        setClass('sleeping', false);
        setClass('awake', true);
      }
      trackStatus();
      applyHitTest();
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
  }

  function scheduleSleepCheck(delay = SLEEP_DELAY) {
    if (isPreview || body.classList.contains('presence-asleep')) return;
    // 专注期间不进入睡眠倒计时；流程结束后再按正常规则重新计时。
    if (typeof p5 !== 'undefined' && focusHoldsPetAwake()) return;
    // Only a fresh interaction may restart the countdown. Unrelated pointer
    // movement elsewhere must not keep postponing bedtime forever.
    if (state.playing || state.dragging || sleepTimer) return;
    sleepTimer = window.setTimeout(() => {
      sleepTimer = 0;
      const d = distanceToCursor();
      if (state.playing || state.dragging) return;
      if (d <= FAR) {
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

  // 旧版椭圆可点击范围保持不变（兼容既有 hover / 唤醒判定）；部位命中另走 hitPart。
  function insideBody(p) {
    if (ZONES) return ZONES.insideBody(p);
    const nx = (p.x - CX) / 25.5;
    const ny = (p.y - CY) / 27.5;
    return nx * nx + ny * ny <= 1;
  }

  // 同一部位 900ms 内只反馈一次，避免悬停抖动把动作刷成鬼畜。
  function canReactPart(part, cooldown = PART_REACT_COOLDOWN_MS) {
    const last = state.partReactAt[part];
    // 注意 0 表示"从未反馈"：不能用 now() - 0 判断，否则页面启动 1.8s 内会误判。
    if (last && now() - last < cooldown) return false;
    state.partReactAt[part] = now();
    return true;
  }

  function reactToPart(part, side) {
    if (!part || !state.awake || state.snapLock || state.dragging || document.hidden) return;
    if (part === 'head') {
      if (!canReactPart('head')) return;
      motion('partPet');
      broadcastPetEvent({ type: 'part_pet', part: 'head' });
    } else if (part === 'antenna') {
      if (!canReactPart('antenna', 1800)) return;
      motion('partPoke', 'antenna');
      broadcastPetEvent({ type: 'part_poke', part: 'antenna' });
    } else if (part === 'arm') {
      if (!canReactPart('arm')) return;
      motion('partTouch', 'arm', side || 'L');
      broadcastPetEvent({ type: 'part_touch', part: 'arm', side: side || 'L' });
    }
    // face / body / core 的强反馈分别交给长按与 pointerdown，不在这里刷事件。
  }

  function releaseCoreHold() {
    if (!state.coreHolding) return;
    state.coreHolding = false;
    motion('partHold', 'core', false);
  }

  // 凝视回避：指针贴近且连续 5s 几乎不动 → caught_staring 小剧场，45s 冷却。
  function trackStare(local) {
    if (!state.awake || state.snapLock || state.dragging || isPreview) return;
    const distance = Math.hypot(local.x - CX, local.y - CY);
    const moved =
      Math.hypot(local.x - state.stareLastX, local.y - state.stareLastY) > STARE_MOVE_EPS;
    state.stareLastX = local.x;
    state.stareLastY = local.y;
    if (distance > NEAR || moved) {
      state.stareSince = 0;
      return;
    }
    if (now() < state.stareCooldownUntil) {
      state.stareSince = 0;
      return;
    }
    if (!state.stareSince) {
      state.stareSince = now();
      return;
    }
    if (now() - state.stareSince < STARE_HOLD_MS) return;
    state.stareSince = 0;
    state.stareCooldownUntil = now() + STARE_COOLDOWN_MS;
    motion('playSequence', 'caught_staring', { force: true });
    broadcastPetEvent({
      type: 'stare_avoid',
      part: 'face',
      heldMs: STARE_HOLD_MS,
      cooldownMs: STARE_COOLDOWN_MS,
    });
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

  function cancelLongPress() {
    window.clearTimeout(longPressTimer);
    longPressTimer = 0;
  }

  function startLongPress() {
    longPressTimer = 0;
    if (!press || press.moved || state.longPressed) return;
    state.longPressed = true;
    // 长按松手后必须吞掉 click / dblclick，避免误触播放或暂停。
    suppressClick = true;
    clearPendingClick();
    press.part = press.part || 'body';
    motion('longpressStart');
    broadcastPetEvent({ type: 'longpress_start', part: press.part });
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
      showFeedback('还没有歌曲');
      showHint();
    }
  }

  function openPlayer() {
    clearPendingClick();
    pulseClass('react', 360);
    burst('star', 2);
    motion('interact');
    showFeedback('正在打开播放器');
    hideControls();
    try {
      window.lumi.petOpenPlayer();
    } catch {
      /* ignore */
    }
  }

  controls.addEventListener('click', async (event) => {
    const button = event.target.closest('button');
    if (!button || controls.hidden) return;
    clearPendingClick();
    const command = button.dataset.cmd;
    if(command==='voice-stop')voiceOutput.stop('explicit-stop');
    else if (command === 'toggle') togglePlayback();
    else if (command === 'open') openPlayer();
    else if (command === 'chat') {
      hideControls();
      try {
        const opened = await window.lumi.companionOpenInput();
        if (!opened) showFeedback('对话暂时打不开，请稍后再试');
      } catch {
        showFeedback('对话暂时打不开，请稍后再试');
      }
    } else {
      window.lumi.petCommand(command);
      if (!state.hasTrack) showFeedback('还没有歌曲');
    }
  });

  document.addEventListener('focusin', updateHudVisibility);
  document.addEventListener('focusout', () => queueMicrotask(updateHudVisibility));
  controls.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      petWrap.focus();
      hideControls();
    }
  });
  window.lumi.onMode?.(() => {
    clearPendingClick();
    hideControls();
  });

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
      voiceOutput.stop('hidden');
      cancelPress();
      hideControls();
      pauseTransientMotion();
      return;
    }
    resumeTransientMotion();
  });

  // ------------------------------------------------------------- cursor feed

  window.lumi.onCursor((pos) => {
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || body.classList.contains('presence-asleep')) return;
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
    trackStare(local);

    const d = distanceToCursor();
    const near = d <= NEAR;

    if (near) {
      cancelSleepTimer();
      if (!state.awake) wakeUp(d > NEAR);
    } else if (state.awake && !state.dragging) {
      scheduleSleepCheck();
    }

    // 5 部位热区：进入/离开某部位时给对应反馈（同一部位有节流）。
    const partInfo = hitPartDetail(local);
    const part = partInfo.part;
    if (part !== state.hoverPart) {
      state.hoverPart = part;
      if (part === 'head') state.petStrokeX = local.x;
      if (part) reactToPart(part, partInfo.side);
      if (part !== 'core') releaseCoreHold();
    } else if (part === 'head' && state.awake) {
      // 在头部区域左右轻划 = 抚摸：横向位移超过 1.1 局布局像素就补一次反馈。
      if (Math.abs(local.x - state.petStrokeX) > 1.1) {
        state.petStrokeX = local.x;
        reactToPart('head');
      }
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
        speak('interact', { sub: 'hover' });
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
    const wasPlaying = state.playing;
    const nextPlaying = !!s.playing;
    const nextTitle = s.title || '';
    const nextArtist = s.artist || '';
    const nextKey = nextTitle ? (nextTitle + '\0' + nextArtist) : '';

    state.playing = nextPlaying;
    state.title = nextTitle;
    state.artist = nextArtist;
    state.hasTrack = !!s.hasTrack;
    if (wasPlaying !== nextPlaying || !hasInitialState || nextKey !== lastAnnouncedTrackKey) syncPlaybackButton();
    // Phase 7：真实音量随 player:state 回传，弧形音量条以它为准（滚轮只是乐观预览）。
    if (Number.isFinite(s.volume)) {
      state.volume = Math.min(1, Math.max(0, Number(s.volume)));
      state.muted = !!s.muted;
      paintVolumeArc(state.muted ? 0 : state.volume * 100);
    } else if (typeof s.muted === 'boolean') {
      state.muted = !!s.muted;
      paintVolumeArc(state.muted ? 0 : state.volume * 100);
    }

    const firstState = !hasInitialState;
    hasInitialState = true;
    const trackChanged = !firstState && !!nextKey && nextKey !== lastAnnouncedTrackKey;

    // Phase 3 owns the spoken commentary. The old title bubble is kept only
    // as a fallback when pet-speech.js is unavailable (and for snapshots).
    if (nextPlaying && nextTitle && !p3.firstPlayDone) {
      p3.firstPlayDone = true;
      onFirstPlay(nextTitle, nextArtist);
    } else if (trackChanged) {
      onTrackChanged(nextTitle, nextArtist);
    } else if (!nextKey && window.lumiBubble?.getState?.().scene === 'track_change') {
      hideTrackBubble();
    }
    lastAnnouncedTrackKey = nextKey;

    syncListening(wasPlaying, nextPlaying);
    if (body.classList.contains('presence-asleep')) return;
    updatePlayState();
    if (wasPlaying !== nextPlaying && p5.phase === 'focusing') {
      motion('setStance', 'focus_quiet', { force: true });
    }
  });

  window.lumi.onBeat((b) => {
    if (!state.playing) return;
    state.lastBeatAt = now();
    const strength = b && Number.isFinite(b.strength) ? b.strength : 0.6;
    if (strength < 0.16) return;
    // 向后兼容旧负载 { at, strength }：没有 tier 时 pet-motion 只做节拍表现。
    const meta = b && b.tier ? { tier: b.tier, energyAvg: b.energyAvg } : null;
    pulseClass('beat', 220);
    motion('beat', strength, meta);
    if (!reduceMotion && Math.random() < 0.75) spawnParticle('note');
  });

  // 主进程甩动过猛 -> pet:dizzy：mood-dizzy + 面罩晕眩图形 2000ms，并广播给台词系统。
  try {
    window.lumi.onDizzy?.((payload) => {
      if (!state.awake || state.snapLock || document.hidden) return;
      pulseClass('react', 600);
      motion('dizzy', 2000);
      broadcastPetEvent({
        type: 'dizzy',
        part: 'body',
        speed: payload && Number.isFinite(payload.speed) ? payload.speed : null,
      });
    });
  } catch {
    /* preload missing */
  }

  // ------------------------------------------------------------- Phase 7 · 滚轮控音 + 弧形音量条
  //
  // 指针停在桌宠本体上时：上滚 +5%、下滚 -5%，45ms 防抖后通过 pet:volume-step 交给
  // 播放器改真实音量；胸口 .volume-arc 用 stroke-dashoffset 表达 270° 弧长，
  // 滚动瞬间亮起百分比微标签，1.4 秒没有滚轮操作后柔和淡出。
  // 严格不干扰单击播/停、双击开窗、拖拽与部位热区：wheel 既不冒泡成 click 也不改指针捕获。

  const VOLUME_ARC = Object.freeze({ radius: 21, sweepDeg: 270, step: 0.05, debounceMs: 45, fadeMs: 1400 });
  const VOLUME_ARC_LENGTH = 2 * Math.PI * VOLUME_ARC.radius * (VOLUME_ARC.sweepDeg / 360);
  const VOLUME_ARC_CIRCUMFERENCE = 2 * Math.PI * VOLUME_ARC.radius;

  const volumeArcEl = document.querySelector('.volume-arc');
  const volumeTrackEl = document.querySelector('.volume-arc-track');
  const volumeLabelEl = document.getElementById('volumeLabel');

  let volumeFadeTimer = 0;
  let volumeHoldUntil = 0;
  let wheelLastAt = 0;

  if (volumeArcEl) {
    volumeArcEl.style.strokeDasharray = VOLUME_ARC_LENGTH.toFixed(2) + ' ' + VOLUME_ARC_CIRCUMFERENCE.toFixed(2);
  }
  if (volumeTrackEl) {
    volumeTrackEl.style.strokeDasharray = VOLUME_ARC_LENGTH.toFixed(2) + ' ' + VOLUME_ARC_CIRCUMFERENCE.toFixed(2);
    volumeTrackEl.style.strokeDashoffset = '0';
  }

  function paintVolumeArc(percent) {
    const value = Math.min(100, Math.max(0, Math.round(Number(percent) || 0)));
    state.volumePercent = value;
    if (volumeArcEl) {
      const offset = VOLUME_ARC_LENGTH * (1 - value / 100);
      volumeArcEl.style.strokeDashoffset = offset.toFixed(2);
    }
    if (volumeLabelEl) volumeLabelEl.textContent = value + '%';
    body.classList.toggle('muted', !!state.muted);
  }

  function showVolumeArc(holdMs) {
    body.classList.add('volume-active');
    volumeHoldUntil = Math.max(volumeHoldUntil, now() + (Number.isFinite(holdMs) ? holdMs : 0));
    if (volumeFadeTimer) window.clearTimeout(volumeFadeTimer);
    volumeFadeTimer = window.setTimeout(() => {
      volumeFadeTimer = 0;
      if (now() < volumeHoldUntil) {
        showVolumeArc(0);
        return;
      }
      body.classList.remove('volume-active');
    }, VOLUME_ARC.fadeMs);
  }

  function sendVolumeStep(direction) {
    if (!window.lumi || typeof window.lumi.petVolumeStep !== 'function') return false;
    try {
      window.lumi.petVolumeStep({ delta: direction * VOLUME_ARC.step });
      return true;
    } catch {
      return false;
    }
  }

  function nudgeVolume(direction) {
    const next = Math.min(1, Math.max(0, Math.round((state.volume + direction * VOLUME_ARC.step) * 100) / 100));
    state.volume = next;
    if (next > 0) state.muted = false;
    paintVolumeArc(next * 100);
    showVolumeArc();
    sendVolumeStep(direction);
    applyHitTest();
  }

  petWrap.addEventListener(
    'wheel',
    (e) => {
      if (state.snapLock || state.dragging || press) return;
      // 只有指针真的在桌宠本体上才响应（气泡/空白区域不抢滚轮）。
      if (!insideBody(state.cursorLocal) && !state.hovering) return;
      const deltaY = Number(e.deltaY);
      if (!Number.isFinite(deltaY) || deltaY === 0) return;
      const at = now();
      if (wheelLastAt && at - wheelLastAt < VOLUME_ARC.debounceMs) {
        e.preventDefault();
        return;
      }
      wheelLastAt = at;
      e.preventDefault();
      nudgeVolume(deltaY < 0 ? 1 : -1);
    },
    { passive: false }
  );

  // ------------------------------------------------------------- Phase 7 · 歌词跟唱

  let lastSingLine = '';

  function singAlongFromLyrics(payload) {
    if (!payload || typeof payload !== 'object') return false;
    if (state.snapLock || document.hidden) return false;
    if (!state.awake || state.dragging) return false;
    if (!payload.playing) return false;
    const line = typeof payload.line === 'string' ? payload.line : '';
    if (!line || line === lastSingLine) return false;
    lastSingLine = line;
    // 跟唱守卫（vibe_* 听歌态 / 无 Sequence / 未暂停）全部在 pet-motion 里统一判断。
    return !!motion('singAlong', { intensity: 0.55 });
  }

  if (typeof window.lumi.onLyricsLine === 'function') {
    window.lumi.onLyricsLine((payload) => {
      singAlongFromLyrics(payload);
    });
  }

  // ------------------------------------------------------------- Phase 7 · 锁屏 / 休眠抑制

  function forcePresenceSleep() {
    cancelSleepTimer();
    stopBlinking();
    stopNoteLoop();
    clearParticles();
    clearTransientTimers();
    releaseCoreHold();
    hideTrackBubble();
    state.awake = false;
    state.hovering = false;
    state.hoverPart = null;
    state.dragging = false;
    setClass('sleeping', true);
    setClass('awake', false);
    setClass('happy', false);
    setClass('dancing', false);
    setClass('tracking', false);
    setClass('hud-on', false);
    body.classList.add('presence-asleep');
    voiceOutput.stop('presence-suppressed');
    cancelPress();
    hideControls();
    setPatrolHold('hover', false);
    motion('setCompanionPhase', 'done');
    // 全部微动与呼吸动画停住：锁屏 / 休眠期间桌宠是零动画的静帧。
    try {
      window.lumiMotion?.pauseAll?.();
      window.lumiMotion?.sleep?.();
    } catch {
      /* motion library optional */
    }
    applyHitTest();
  }

  function resumeFromPresence() {
    body.classList.remove('presence-asleep');
    try {
      window.lumiMotion?.resume?.();
    } catch {
      /* ignore */
    }
    if (!state.awake) wakeUp(false);
    state.dancing = false;
    updatePlayState();
    if (p5.phase === 'focusing') motion('setStance', 'focus_quiet', { force: true });
    startBlinking();
    scheduleSleepCheck();
    applyHitTest();
  }

  if (typeof window.lumi.onPresence === 'function') {
    window.lumi.onPresence((payload) => {
      const mode = payload && payload.mode;
      if (mode === 'sleep') forcePresenceSleep();
      else if (mode === 'wake') resumeFromPresence();
    });
  }

  // ------------------------------------------------------------- Phase 7 · 对话回应（气泡 + 口型 + 语音）

  let speechVoices = [], voiceOutputName='';
  function refreshVoices() {
    try {
      speechVoices = window.speechSynthesis && typeof window.speechSynthesis.getVoices === 'function'
        ? window.speechSynthesis.getVoices() || []
        : [];
    } catch {
      speechVoices = [];
    }
  }
  refreshVoices();
  try {
    window.speechSynthesis?.addEventListener?.('voiceschanged', refreshVoices);
  } catch {
    /* 某些平台没有 voiceschanged */
  }

  function pickChineseVoice(name=voiceOutputName,strict=false) {
    if (!speechVoices.length) refreshVoices();
    return window.LumiSynthesis.resolve(name,(n,s)=>window.LumiVoiceOutput.selectLocalChineseVoice(speechVoices,n,s),strict);
  }

  // 系统没有可用语音 / 免打扰 / 专注 / 深夜时一律静默：主进程已经把前三类算好，
  // 这里补最后一层"系统是否真的有语音"的判断，任何异常都不出声也不报错。
  let voiceInputActive=false;
  // Real output events own the mouth. Text typing owns only its light cue.
  let mouthOwner=0, mouthTimer=0;
  function clearMouth(){
    window.clearTimeout(mouthTimer);mouthTimer=0;mouthOwner=0;
    body.classList.remove('voice-mouth-active');body.dataset.speechShape='rest';
  }
  function applyVoiceMouth(status){
    clearMouth();
    if(status.state==='speaking'&&!document.hidden&&!body.classList.contains('presence-asleep')){
      mouthOwner=status.id;body.dataset.speechShape='small';body.classList.add('voice-mouth-active');
    }
  }
  function applyVoiceBoundary(event){
    if(event.id!==mouthOwner||!mouthOwner||reduceMotion||document.hidden||
      !body.classList.contains('voice-mouth-active'))return;
    window.clearTimeout(mouthTimer);
    body.dataset.speechShape=['rest','small','open'].includes(event.shape)?event.shape:'small';
    // Return to steady voice-active posture; no fabricated continuous phoneme cycle.
    mouthTimer=window.setTimeout(()=>{
      if(mouthOwner===event.id&&body.classList.contains('voice-mouth-active'))body.dataset.speechShape='small';
    },135);
  }
  const synthesizer=window.LumiSynthesis.create(window.lumi);
  let auditionFromStudio=false;
  const sentences=window.LumiSynthesis.queue(text=>{
    const voice=pickChineseVoice();
    return voice&&!auditionFromStudio&&voiceOutput.start(text,voice,{mood:'idle'});
  });
  window.lumi.onStudioSentence?.(s=>sentences.push(s));
  window.lumi.onStudioAudition?.(({name,text})=>{
    sentences.stop();voiceOutput.stop('replaced');
    const v=pickChineseVoice(name,true);
    auditionFromStudio=true;
    if(!v||!voiceOutput.start(text,v,{mode:'island',mood:'calm'})){
      auditionFromStudio=false;window.lumi.studioSpoken('unavailable');
    }
  });
  const voiceOutput=window.LumiVoiceOutput.createVoiceOutput({
    canSpeak:request=>!state.snapLock&&(!document.hidden||request.mode==='island')&&!body.classList.contains('presence-asleep')&&
      (state.voiceEnabled||request?.mode==='audition'||request.mode==='island')&&!p5.suppressDnd&&!p5.suppressFocus&&!voiceInputActive,
    adapter:{
      speak:(sentence,voice,events,prosody)=>{
        if(voice.cosy)return synthesizer.speak(sentence,events,prosody.volume);
        const utter=new SpeechSynthesisUtterance(sentence);utter.voice=voice;utter.lang='zh-CN';utter.rate=prosody.rate;utter.pitch=prosody.pitch;utter.volume=prosody.volume;
        utter.onstart=events.start;utter.onend=events.end;utter.onerror=events.error;
        utter.onboundary=event=>events.boundary({charIndex:event.charIndex,name:event.name});
        window.speechSynthesis.speak(utter);
      },
      cancel:()=>{synthesizer.cancel();window.speechSynthesis?.cancel()}
    },
    notifyBoundary:applyVoiceBoundary,
    notify:status=>{
      if(status.state==='idle'){
        sentences.ended(status.reason==='completed');
        if(auditionFromStudio){auditionFromStudio=false;window.lumi.studioSpoken(status.reason)}
      }
      applyVoiceMouth(status);
      const active=status.state==='queued'||status.state==='speaking';
      const stop=controls.querySelector('[data-cmd="voice-stop"]');if(stop)stop.hidden=!active;
      body.classList.toggle('voice-output-active',active);
      motion('setSpeaking',status.state==='speaking','audio');
      window.lumi.petVoiceState?.(status);
    }
  });
  function speakCompanionLine(text, plan, mood) {
    const voicePlan=plan&&typeof plan==='object'?plan:{};
    if(!voicePlan.speak||auditionFromStudio)return false;
    const voice=pickChineseVoice();
    if(!voice)return false;
    return voiceOutput.start(String(voicePlan.text||text||''),voice,{mood});
  }
  window.lumi.onPetVoicePreview?.((payload)=>{
    if(!Number.isSafeInteger(payload?.id))return;
    const localVoice=pickChineseVoice(typeof payload.name==='string'?payload.name:'',true);
    if(!localVoice||(!localVoice.cosy&&typeof window.speechSynthesis==='undefined')){
      window.lumi.petVoicePreviewResult?.({id:payload.id,reason:'unavailable'});return;
    }
    // Fixed sample, no arbitrary renderer text. Only a direct user audition request
    // may speak even when automatic reply speech is disabled.
    const started=voiceOutput.start('你好，我是 Lumi。今天想听点什么呢？',localVoice,{mode:'audition',mood:'calm'});
    window.lumi.petVoicePreviewResult?.({id:payload.id,reason:started?'started':'suppressed'});
  });
  window.lumi.onPetVoiceStop?.(()=>{sentences.stop();if(!voiceOutput.stop('explicit-stop'))window.lumi.petVoiceState?.({state:'idle'});});
  window.addEventListener('beforeunload',()=>voiceOutput.stop('closed'));

  function replyMoodToBubble(mood) {
    if (mood === 'happy') return 'happy';
    if (mood === 'focus') return 'focus';
    return 'idle';
  }

  if (typeof window.lumi.onPetSay === 'function') {
    window.lumi.onPetSay((payload) => {
      if (!payload || typeof payload.text !== 'string' || !payload.text.trim()) return;
      if (state.snapLock || body.classList.contains('presence-asleep')) return;
      const text = payload.text.trim();
      const debug = motion('getDebugState');
      const phase = motion('getCompanionPhase')?.phase;
      if (!debug?.busy && !debug?.sequence && !phase && !p5.suppressDnd && !p5.suppressFocus &&
          !voiceInputActive && !document.hidden && !body.classList.contains('video-action-active') &&
          voiceOutput.status()==='idle' && !reduceMotion) {
        motion('playAtom',payload.mood==='happy'?'happyPulse':'quickNod',{params:{intensity:0.78}});
      }
      // 气泡自带打字机与"说话口型"（lumiMotion.setSpeaking），这里只补一个回应小动作。
      if (!payload.quietBubble) {
        const shown = window.lumiBubble && typeof window.lumiBubble.show === 'function'
          ? window.lumiBubble.show({ text, mood: replyMoodToBubble(payload.mood), scene: 'companion' }, { holdMs: 6400, allowSleeping: true })
          : false;
        if (!shown) showTrackBubble(text, 6000);
      }
      speakCompanionLine(text, payload.voice, payload.mood);
      broadcastPetEvent({ type: 'companion_reply', part: 'body', source: payload.source || 'local' });
    });
  }

  // Phase 8：主进程推送 searching / thinking / done 三阶段，桌宠同步演出。
  // 气泡摘要仍走 pet:say（主进程已经截成 ≤34 字），这里只负责姿态、面罩与状态文字。
  if (typeof window.lumi.onPetCompanionPhase === 'function') {
    let latestRequestId = 0;
    let finished = false;
    window.lumi.onPetCompanionPhase((payload) => {
      if (!payload || typeof payload !== 'object' || state.snapLock) return;
      const phase = String(payload.phase || '');
      if (phase !== 'searching' && phase !== 'thinking' && phase !== 'executing' && phase !== 'done') return;
      const id = payload.requestId;
      if (Number.isSafeInteger(id)) {
        if (id < latestRequestId || (id === latestRequestId && finished)) return;
        latestRequestId = id;
      }
      finished = phase === 'done';
      if (body.classList.contains('presence-asleep')) return;
      if (phase !== 'done' && !state.awake) wakeUp(true);
      if (window.lumiMotion && typeof window.lumiMotion.setCompanionPhase === 'function') {
        window.lumiMotion.setCompanionPhase(phase);
      }
      if (phase === 'searching') setStatus('正在全网查资料…');
      else if (phase === 'executing') setStatus(typeof payload.summary==='string'?payload.summary.slice(0,40):'执行计划中…');
      else if (phase === 'thinking') setStatus('思考中…');
      else setStatus(state.playing ? '在听歌' : '待机中');
      broadcastPetEvent({ type: 'companion_phase', part: 'body', phase });
    });
  }

  // Dedicated voice state: do not pretend the pet is listening unless a
  // user-triggered microphone session was authorized by the main process.
  if (typeof window.lumi.onVoicePhase === 'function') {
    let voiceId = '';
    window.lumi.onVoicePhase((payload) => {
      if(!payload?.id||state.snapLock)return;
      const asleep=body.classList.contains('presence-asleep');
      if(payload.phase==='listening'){
        voiceId=payload.id;voiceInputActive=true;voiceOutput.stop('voice-input');
        if(asleep)return;
        if(!state.awake)wakeUp(true);
        motion('setCompanionPhase','listening');setStatus('正在听你说话…');
      }else if(payload.id===voiceId&&payload.phase==='transcribing'){
        if(!asleep){motion('setCompanionPhase','thinking');setStatus('正在转写语音…');}
      }else if(payload.id===voiceId&&['done','cancelled','error'].includes(payload.phase)){
        voiceId='';voiceInputActive=false;
        if(!asleep){motion('setCompanionPhase','done');setStatus(state.playing?'播放中':'待机中');}
      }
    });
  }

  // ------------------------------------------------------------- interactions

  petWrap.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || press || document.hidden || body.classList.contains('presence-asleep')) return;
    clearPendingClick();
    cancelLongPress();
    const local = localFromClient(e.clientX, e.clientY);
    const partInfo = hitPartDetail(local);
    press = {
      pointerId: e.pointerId,
      x: e.screenX,
      y: e.screenY,
      moved: false,
      startedAt: now(),
      part: partInfo.part,
      side: partInfo.side,
    };
    suppressClick = false;
    state.longPressed = false;

    if (partInfo.part === 'core') {
      // 按住胸口核心：核心灯渐亮 + 面罩 ring 充能
      state.coreHolding = true;
      motion('partHold', 'core', true);
      broadcastPetEvent({ type: 'part_hold', part: 'core' });
    } else if (partInfo.part === 'head' || partInfo.part === 'face' || partInfo.part === 'body') {
      // 长按判定：>550ms 且位移 <=5px 才进入挣扎小动作
      longPressTimer = window.setTimeout(startLongPress, LONG_PRESS_MS);
    } else if (partInfo.part === 'antenna') {
      motion('partPoke', 'antenna');
      broadcastPetEvent({ type: 'part_poke', part: 'antenna' });
    }

    try {
      petWrap.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    e.preventDefault();
  });

  petWrap.addEventListener('pointermove', (e) => {
    if (!press || e.pointerId !== press.pointerId) return;
    const dx = e.screenX - press.x;
    const dy = e.screenY - press.y;
    if (!press.moved && Math.hypot(dx, dy) > LONG_PRESS_MAX_MOVE) {
      cancelLongPress();
      releaseCoreHold();
      press.moved = true;
      state.dragging = true;
      hideControls();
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
    if (!press || (e && e.pointerId !== press.pointerId)) return;
    const active = press;
    press = null;
    cancelLongPress();
    const wasDrag = active.moved;
    const wasLong = state.longPressed;
    state.longPressed = false;
    releaseCoreHold();
    const quick = now() - active.startedAt < LONG_PRESS_MS;

    if (wasLong || wasDrag || cancelled) {
      suppressClick = true;
      state.lastGestureEndAt = now();
      clearPendingClick();
      if (wasLong) {
        motion('longpressEnd');
        broadcastPetEvent({ type: 'longpress_end', part: active.part || 'body' });
      }
    }
    if (wasDrag) {
      if (e && !cancelled) {
        state.cursorWindow = { x: e.clientX, y: e.clientY };
        state.cursorLocal = localFromClient(e.clientX, e.clientY);
      }
      state.dragging = false;
      setClass('dragging', false);
      try {
        window.lumi.petDragEnd({cancelled:!!cancelled});
      } catch {
        /* ignore */
      }
    }
    applyHitTest();
    if (wasDrag || wasLong || cancelled) {
      scheduleSleepCheck();
      return;
    }

    if (e && e.button !== 0) return;
    if (!quick) return;
    // 双击窗口内仅反馈按下，不先切换播放再补发相反命令。
    clearPendingClick();
    pulseClass('react', 240);
    clickTimer = window.setTimeout(() => {
      clickTimer = 0;
      // Pack A：木鱼态下单点 = 手敲一下，不误触播放/暂停。
      if (packATapIntercept()) return;
      motion('interact');
      registerPoke();
      togglePlayback();
    }, systemDoubleClickDelay);
  }

  petWrap.addEventListener('pointerup', (e) => {
    endPress(e, false);
  });

  function cancelPress() {
    clearPendingClick();
    endPress(null, true);
    setPatrolHold('press', false);
  }

  petWrap.addEventListener('pointercancel', (e) => endPress(e, true));
  petWrap.addEventListener('lostpointercapture', (e) => {
    if (press && e.pointerId === press.pointerId) cancelPress();
  });
  window.addEventListener('blur', () => {
    cancelPress();
    hideControls();
    setPatrolHold('hover', false);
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
    // 拖拽或长按后的双击窗口内，吞掉浏览器合成的双击。
    clearPendingClick();
    if (state.lastGestureEndAt && now() - state.lastGestureEndAt < systemDoubleClickDelay) return;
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
    cancelPress();
    hideControls();
    state.hovering = false;
    setPatrolHold('hover', false);
    try {
      window.lumi.petContextMenu();
    } catch {
      /* ignore */
    }
  });

  calibrateClickDelay();

  // ------------------------------------------------------------- Phase 3 · speech bridge
  //
  // Everything below is additive and grouped in one block so the Phase 2
  // worktree (mask micro-screen / hot zones / drag inertia) can merge cleanly.
  // Speech decisions live in renderer/pet-speech.js, bubble rendering in
  // renderer/pet-bubble.js; this block only maps desktop events to scenes.

  const p3 = {
    firstPlayDone: false,
    bootGreeted: false,
    trackTimes: [],
    rapidAnnouncedAt: 0,
    listeningAccum: 0,
    listeningSince: 0,
    listenAnnounced: new Set(),
    lateNightKey: '',
    pokes: [],
  };

  // RB-01：名字从配置读取，默认 Lumi；台词模板里永不写死。
  const DISPLAY_NAME =
    (window.__lumiPetConfig && String(window.__lumiPetConfig.displayName || '').trim()) || 'Lumi';
  try {
    window.lumiSpeech?.setDisplayName?.(DISPLAY_NAME);
    window.lumiBubble?.configure?.({ displayName: DISPLAY_NAME });
  } catch {
    /* optional bridges */
  }

  function p3Now() {
    const injected = typeof window.__petNow === 'function' ? Number(window.__petNow()) : NaN;
    return Number.isFinite(injected) ? injected : Date.now();
  }

  function p3Hour() {
    return new Date(p3Now()).getHours();
  }

  function p3Bucket(hour) {
    if (window.LumiPetLines && typeof window.LumiPetLines.bucketForHour === 'function') {
      return window.LumiPetLines.bucketForHour(hour);
    }
    if (hour >= 5 && hour < 12) return 'morning';
    if (hour >= 12 && hour < 18) return 'afternoon';
    if (hour >= 18 && hour < 23) return 'evening';
    return 'late_night';
  }

  function p3NightKey() {
    const date = new Date(p3Now());
    const anchor = new Date(date.getTime());
    if (date.getHours() < 5) anchor.setDate(anchor.getDate() - 1);
    return anchor.getFullYear() + '-' + (anchor.getMonth() + 1) + '-' + anchor.getDate();
  }

  function hasSpeech() {
    return !!(window.lumiSpeech && typeof window.lumiSpeech.trigger === 'function');
  }

  // Single funnel: ask the engine, then let the bubble render the spoken line.
  function speak(scene, ctx, opts) {
    if (state.snapLock || document.hidden || body.classList.contains('presence-asleep')) return null;
    const current = window.lumiBubble?.getState?.();
    const priority = current?.action || ['focus', 'control', 'companion'].includes(current?.scene);
    if (current?.visible && priority && scene !== 'focus') return null;
    if (!hasSpeech()) return null;
    let result = null;
    try {
      result = window.lumiSpeech.trigger(scene, ctx || {}, opts || {});
    } catch {
      return null;
    }
    if (result && result.spoken) {
      window.lumiBubble?.show?.(result);
      // The action button may land right under a resting pointer; refresh the
      // window hit-test so it becomes clickable without another mouse move.
      applyHitTest();
    }
    return result;
  }

  function onFirstPlay(title, artist) {
    if (!hasSpeech()) {
      showTrackBubble(title);
      return;
    }
    speak('play_first', { title, artist, source: 'natural' });
  }

  function onTrackChanged(title, artist) {
    const at = p3Now();
    p3.trackTimes = p3.trackTimes.filter((stamp) => at - stamp <= 30000);
    p3.trackTimes.push(at);
    if (!hasSpeech()) {
      showTrackBubble(title);
      return;
    }
    speak('track_change', { title, artist, source: 'natural' });
    if (p3.trackTimes.length >= 3 && at - p3.rapidAnnouncedAt > 30000) {
      p3.rapidAnnouncedAt = at;
      schedule(() => speak('rapid_skip', { count: p3.trackTimes.length }), 420);
    }
  }

  function syncListening(wasPlaying, isPlaying) {
    const at = p3Now();
    if (isPlaying && !wasPlaying) {
      p3.listeningSince = at;
    } else if (!isPlaying && wasPlaying && p3.listeningSince) {
      p3.listeningAccum += Math.max(0, at - p3.listeningSince);
      p3.listeningSince = 0;
    }
  }

  function getListeningMinutes() {
    const at = p3Now();
    const live = state.playing && p3.listeningSince ? Math.max(0, at - p3.listeningSince) : 0;
    return Math.floor((p3.listeningAccum + live) / 60000);
  }

  function checkListening() {
    if (state.snapLock || document.hidden || !state.playing) return;
    const minutes = getListeningMinutes();
    const next = minutes >= 120 ? 120 : minutes >= 60 ? 60 : 0;
    if (!next || p3.listenAnnounced.has(next)) return;
    p3.listenAnnounced.add(next);
    speak('long_listen', { minutes: next }, { proactive: true });
  }

  function checkLateNight() {
    if (state.snapLock || document.hidden || !state.playing) return;
    const hour = p3Hour();
    if (hour < 23 && hour >= 5) return;
    const key = p3NightKey();
    if (p3.lateNightKey === key) return;
    p3.lateNightKey = key;
    speak('late_night', {}, { proactive: true });
  }

  function bootGreeting() {
    if (p3.bootGreeted || state.snapLock) return;
    // Phase 6：若记忆快照已经用 next_day 开场，就不再补一句普通 boot。
    if (p6.nextDaySpoken) {
      p3.bootGreeted = true;
      return;
    }
    p3.bootGreeted = true;
    speak('boot', { bucket: p3Bucket(p3Hour()) }, { proactive: true });
  }

  // Five quick pokes in six seconds -> sulky overheat reaction.
  function registerPoke() {
    const at = p3Now();
    p3.pokes = p3.pokes.filter((stamp) => at - stamp <= 6000);
    p3.pokes.push(at);
    if (p3.pokes.length < 5) return;
    p3.pokes = [];
    speak('overheat_poke', { count: 5 });
    motion('setStance', 'sulky', { force: true });
    schedule(() => {
      motion('setStance', state.playing ? 'vibe_groove' : 'calm_float', { force: true });
    }, 9000);
  }

  // Phase 2 broadcasts part touches / long press / dizzy / stare-avoid on
  // `lumi:pet-event`; this map makes them usable the moment that lands.
  const PET_EVENT_SUBS = {
    head: 'head',
    face: 'head',
    visor: 'head',
    eye: 'head',
    eyes: 'head',
    cheek: 'head',
    antenna: 'antenna',
    aerial: 'antenna',
    core: 'core',
    chest: 'core',
    heart: 'core',
    screen: 'core',
    arm: 'arm',
    hand: 'arm',
    palm: 'arm',
    shoulder: 'arm',
    longpress: 'longpress',
    long_press: 'longpress',
    hold: 'longpress',
    held: 'longpress',
    dizzy: 'dizzy',
    spin: 'dizzy',
    shake: 'dizzy',
    wobble: 'dizzy',
    stare_avoid: 'stare_avoid',
    stareavoid: 'stare_avoid',
    stare: 'stare_avoid',
    lookaway: 'stare_avoid',
    avoid: 'stare_avoid',
    hover: 'hover',
    enter: 'hover',
    pointerenter: 'hover',
  };

  function mapPetEvent(detail) {
    if (!detail || typeof detail !== 'object') return '';
    const candidates = [detail.sub, detail.type, detail.action, detail.part, detail.zone, detail.name, detail.region];
    for (const candidate of candidates) {
      if (candidate === undefined || candidate === null) continue;
      const key = String(candidate).trim().toLowerCase();
      if (PET_EVENT_SUBS[key]) return PET_EVENT_SUBS[key];
    }
    return '';
  }

  window.addEventListener('lumi:pet-event', (event) => {
    const detail = event && event.detail && typeof event.detail === 'object' ? event.detail : {};
    const sub = mapPetEvent(detail);
    if (!sub) return;
    speak('interact', { sub, source: 'pet-event' });
  });

  // When a bubble appears/disappears the hoverable action zone changes; refresh
  // the transparent-window hit test immediately even if the cursor is still.
  window.addEventListener('lumi:bubble-state', () => applyHitTest());

  window.addEventListener('lumi:bubble-action', (event) => {
    const detail = event && event.detail && typeof event.detail === 'object' ? event.detail : {};
    const action = detail.action && typeof detail.action === 'object' ? detail.action : {};
    const id = String(detail.id || action.id || '');
    if (id === 'rest_hint') {
      try {
        window.lumi.petCommand('pause');
      } catch {
        /* preload missing */
      }
      // Phase 5：长听提醒的「歇 5 分钟」直接启动一轮 5 分钟休息计时。
      try {
        window.lumi.focusStart?.({ break: true, minutes: 5 });
      } catch {
        /* focus bridge missing: 仍然保留暂停 + 气泡确认 */
      }
      // 等快捷动作气泡淡出后再显示确认。
      schedule(() => {
        window.lumiBubble?.show?.({
          id: 'rest_ack',
          scene: 'long_listen',
          text: '好，五分钟。歌替你按下了，休息计时开始。',
          mood: 'idle',
        });
      }, 180);
    } else if (id === 'ack') {
      window.lumiBubble?.show?.({
        id: 'ack',
        scene: 'focus',
        text: '嗯，我收声。',
        mood: 'focus',
      });
    }
  });

  // ------------------------------------------------------------- Phase 5 · focus performance
  //
  // 只消费 main 广播的 focus:state，不改 pet-lines.js / pet-speech.js 内核：
  //  - focusing : focus_quiet + auto 面罩 ring + 主动台词静默 + focus_start 开场
  //  - last5    : 环轻闪 + 微抬头，一次，不弹窗
  //  - complete : 解除静默 + proud_encore + star 粒子 + focus_done 气泡，随后恢复
  //  - pause/stop/resume/restore : 平滑恢复姿态与主动台词通道

  const p5 = {
    phase: 'idle',
    suppressFocus: false,
    suppressDnd: false,
    last5Handled: false,
    celebrated: false,
    restoreTimer: 0,
    session: 0,
  };

  function applySpeechSuppression() {
    const on = p5.suppressFocus || p5.suppressDnd;
    body.classList.toggle('pet-fx-quiet', on);
    if(on||(!state.voiceEnabled&&!auditionFromStudio))voiceOutput.stop(on?'suppressed':'disabled');
    const reason = p5.suppressFocus ? 'focus' : p5.suppressDnd ? 'dnd' : 'manual';
    try {
      window.lumiSpeech?.setSuppressProactive?.(on, reason);
    } catch {
      /* optional bridge */
    }
  }

  function focusHoldsPetAwake() {
    return p5.phase === 'focusing' || p5.phase === 'paused' || p5.phase === 'breaking';
  }

  function focusStanceForPlayback() {
    return state.playing ? 'vibe_groove' : 'calm_float';
  }

  function restorePetAfterFocus(delay = 0) {
    window.clearTimeout(p5.restoreTimer);
    const token = ++p5.session;
    const apply = () => {
      if (token !== p5.session) return;
      motion('setStance', focusStanceForPlayback(), { force: true, lockStance: false });
      motion('setVisorMode', 'auto');
      if (!state.playing && !focusHoldsPetAwake()) scheduleSleepCheck();
    };
    if (delay > 0) {
      p5.restoreTimer = window.setTimeout(apply, delay);
    } else {
      apply();
    }
  }

  function enterFocusPerformance(snapshot) {
    // 从托盘启动时桌宠可能正在打盹：先唤醒，否则 sleeping 样式会隐藏面罩 ring。
    cancelSleepTimer();
    if (!state.awake && !isPreview) wakeUp(true);
    motion('setStance', 'focus_quiet', { force: true });
    motion('setVisorMode', 'auto');
    window.clearTimeout(p5.restoreTimer);
    p5.last5Handled = !!(snapshot && snapshot.last5Done);
  }

  function celebrateFocusDone(snapshot) {
    if (p5.celebrated) return;
    p5.celebrated = true;
    p5.suppressFocus = false;
    applySpeechSuppression();
    motion('setVisorMode', 'auto');
    motion('playSequence', 'proud_encore', { force: true });
    burst('star', 8);
    schedule(() => burst('star', 4), 900);
    const minutes =
      (snapshot && snapshot.config && snapshot.config.focusMinutes) ||
      Math.max(1, Math.round(((snapshot && snapshot.durationMs) || 0) / 60000));
    speak('focus', { sub: 'focus_done', minutes }, { proactive: false });
    // 5.6s 小剧场播完再回落到听歌 / 待机姿态，避免把庆祝动作当场掐断。
    restorePetAfterFocus(6000);
  }

  function applyFocusState(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    const phase = String(snapshot.phase || 'idle');
    const previous = p5.phase;
    const event = String(snapshot.event || '');
    p5.phase = phase;
    p5.suppressFocus = phase === 'focusing';
    applySpeechSuppression();

    if (phase === 'focusing') {
      if (event === 'start' || previous !== 'focusing') {
        p5.celebrated = false;
        enterFocusPerformance(snapshot);
        if (event === 'start') {
          const minutes =
            (snapshot.config && snapshot.config.focusMinutes) ||
            Math.max(1, Math.round((snapshot.durationMs || 0) / 60000));
          // 被动通道：不算主动打扰配额，只伴随用户刚按下的动作说一句。
          speak('focus', { sub: 'focus_start', minutes }, { proactive: false });
        }
      }
      if ((event === 'last5' || snapshot.last5Done) && !p5.last5Handled) {
        p5.last5Handled = true;
        // 最后 5 分钟：环轻闪 + 微抬头看一眼，无气泡、无系统通知。
        motion('flashFocusRing', 3);
        motion('playAtom', 'curiousPeek', { force: true, params: { intensity: 0.7 } });
      }
      return;
    }

    if (event === 'complete' || (previous === 'focusing' && (phase === 'breaking' || phase === 'completed'))) {
      celebrateFocusDone(snapshot);
      return;
    }

    if (phase === 'breaking') {
      // 从暂停直接结束、或只是休息中：不庆祝，但保证静默解除与姿态自然。
      p5.celebrated = p5.celebrated || event === 'break-start';
      p5.suppressFocus = false;
      applySpeechSuppression();
      if (previous === 'paused' || event === 'break-start') restorePetAfterFocus(0);
      return;
    }

    // idle / completed / paused / stop / pause / break-complete
    p5.suppressFocus = false;
    applySpeechSuppression();
    if (previous === 'focusing' || previous === 'paused' || event === 'stop' || event === 'pause' || event === 'break-complete') {
      p5.celebrated = false;
      restorePetAfterFocus(0);
    }
  }

  try {
    window.lumi.onFocusState?.((snapshot) => applyFocusState(snapshot));
  } catch {
    /* preload missing */
  }

  // Phase 4 的免打扰广播必须真正接到台词调度器；与专注静默做 OR 合并，
  // 避免「专注中用户关掉免打扰」把主动台词重新放出来。
  try {
    window.lumi.onPetSettings?.((settings) => {
      p5.suppressDnd = !!(settings && settings.dnd);
      // Phase 7：语音开关与桌面歌词状态下发给桌宠，气泡/口型据此决定是否朗读。
      state.voiceEnabled = !!(settings && settings.voiceEnabled);
      if(typeof settings?.voiceOutputName==='string'&&settings.voiceOutputName!==voiceOutputName){
        sentences.stop();voiceOutput.stop('voice-changed');voiceOutputName=settings.voiceOutputName;
      }
      body.classList.toggle('voice-enabled', state.voiceEnabled);
      applySpeechSuppression();
    });
  } catch {
    /* preload missing */
  }

  window.lumiPetPhase5 = {
    getState() {
      const motionState = motion('getDebugState') || null;
      return {
        phase: p5.phase,
        suppressFocus: p5.suppressFocus,
        suppressDnd: p5.suppressDnd,
        last5Handled: p5.last5Handled,
        celebrated: p5.celebrated,
        stance: motionState ? motionState.stance : null,
        visorMode: motionState ? motionState.visorMode : null,
        focusRingFlashing: !!(motionState && motionState.focusRingFlashing),
        playing: state.playing,
        speech: hasSpeech() ? window.lumiSpeech.getState?.() : null,
        recentLogs: hasSpeech() ? window.lumiSpeech.getRecentLogs?.(12) : [],
        bubble: window.lumiBubble?.getState?.() || null,
      };
    },
  };

  // Preview-only test section: appended into the existing scrollable debug
  // column so the panel layout / order of motion controls is untouched.
  function mountSpeechDebugPanel() {
    if (!isPreview || !debugPanel || !hasSpeech()) return;
    const columns = debugPanel.querySelectorAll('.dbg-col');
    if (!columns.length) return;
    const section = debugSection('台词 / 气泡（P3）');
    const defs = [
      ['开机', 'boot', { bucket: p3Bucket(p3Hour()) }, {}],
      ['首播', 'play_first', { title: '晴天', artist: '周杰伦' }, {}],
      ['切歌', 'track_change', { title: '夜曲', artist: '周杰伦' }, {}],
      ['连切', 'rapid_skip', {}, {}],
      ['连听 1h', 'long_listen', { minutes: 60 }, {}],
      ['连听 2h', 'long_listen', { minutes: 120 }, {}],
      ['深夜', 'late_night', {}, {}],
      [
        '次日引用',
        'next_day',
        { sub: 'top_artist', topArtist: '周杰伦', topTrack: '夜曲', seenDays: 4, closeHour: '2' },
        {},
      ],
      ['唤醒', 'idle_wake', {}, {}],
      ['悬停', 'interact', { sub: 'hover' }, {}],
      ['天线', 'interact', { sub: 'antenna' }, {}],
      ['连戳', 'overheat_poke', { count: 5 }, {}],
      ['专注开始', 'focus', { sub: 'focus_start' }, {}],
      ['专注最后5分', 'focus', { sub: 'focus_last5' }, {}],
      ['专注结束', 'focus', { sub: 'focus_done' }, {}],
      [
        '带按钮气泡',
        null,
        null,
        { direct: { text: '听了一小时，站起来走两步？', mood: 'idle', action: { id: 'rest_hint', label: '歇 5 分钟' } } },
      ],
    ];
    for (const [label, scene, ctx, extra] of defs) {
      const btn = debugButton(label, '', () => {
        if (extra.direct) {
          window.lumiBubble?.show?.(extra.direct);
          return;
        }
        speak(scene, ctx, { force: true });
      });
      btn.title = scene ? scene : 'bubble-action';
      section.grid.append(btn);
    }
    const muteBtn = debugButton('总开关', '', (button) => {
      const enabled = window.lumiSpeech.getEnabled ? !window.lumiSpeech.getEnabled() : false;
      window.lumiSpeech.setEnabled?.(enabled);
      button.classList.toggle('is-active', enabled === false);
      button.textContent = enabled ? '总开关：开' : '总开关：关';
    });
    section.grid.append(muteBtn);
    columns[columns.length - 1].append(section.wrap);
  }

  // Exposed for preview / CDP verification and for injectable timers.
  window.lumiPetPhase3 = {
    speak,
    hasSpeech,
    getListeningMinutes,
    processPetEvent: (detail) => window.dispatchEvent(new CustomEvent('lumi:pet-event', { detail })),
    // Verification/debug hook: feed a window-local cursor point through the
    // same hit-test path used by the 45ms cursor poll.
    simulateCursor(point) {
      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return false;
      state.cursorWindow = { x: point.x, y: point.y };
      const bounds = scene.getBoundingClientRect();
      state.cursorLocal = {
        x: (point.x - bounds.left) / SCENE_SCALE,
        y: (point.y - bounds.top) / SCENE_SCALE,
      };
      applyHitTest();
      return wantInteractive;
    },
    setClock(fn) {
      if (typeof fn === 'function') window.__petNow = fn;
      else delete window.__petNow;
    },
    simulateListening(minutes) {
      const value = Math.max(60, Math.round(Number(minutes) || 60));
      p3.listenAnnounced.add(value >= 120 ? 120 : 60);
      return speak('long_listen', { minutes: value }, { proactive: true, force: true });
    },
    getDebugState() {
      return {
        firstPlayDone: p3.firstPlayDone,
        bootGreeted: p3.bootGreeted,
        listeningMinutes: getListeningMinutes(),
        trackTimes: p3.trackTimes.length,
        hasSpeech: hasSpeech(),
        speech: hasSpeech() ? window.lumiSpeech.getState?.() : null,
        bubble: window.lumiBubble?.getState?.() || null,
      };
    },
  };

  schedule(bootGreeting, 1200);
  window.setInterval(checkListening, 10000);
  window.setInterval(checkLateNight, 30000);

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
      state.bubbleFlash = false;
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
      state.bubbleFlash = true;
      setClass('sleeping', false);
      setClass('awake', true);
      setClass('dancing', false);
      setClass('happy', true);
      setClass('hud-on', false);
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
      state.bubbleFlash = true;
      state.title = 'Midnight City Lights';
      setClass('sleeping', false);
      setClass('awake', true);
      setClass('dancing', true);
      setClass('happy', false);
      setClass('hud-hidden', false);
      setClass('show-hint', false);
      showTrackBubble('Midnight City Lights', 5000);
      updateEyes(CX + 10, CY - 15);
      applyHitTest();
      for (let i = 0; i < 6; i += 1) {
        schedule(() => spawnParticle(i % 3 === 0 ? 'star' : 'note', true), i * 140);
      }
      return true;
    }

    return false;
  };

  // ------------------------------------------------------------- preview debug panel

  function debugButton(text, className, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dbg-btn' + (className ? ' ' + className : '');
    btn.textContent = text;
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick(btn);
    });
    return btn;
  }

  function debugSection(title) {
    const wrap = document.createElement('div');
    wrap.className = 'dbg-section';
    const caption = document.createElement('div');
    caption.className = 'dbg-title';
    caption.textContent = title;
    const grid = document.createElement('div');
    grid.className = 'dbg-grid';
    wrap.append(caption, grid);
    return { wrap, grid };
  }

  function buildDebugPanel() {
    if (!isPreview || debugPanel) return;
    const catalog = motion('listCatalog');
    if (!catalog) return;

    const panel = document.createElement('div');
    panel.className = 'debug-panel';
    panel.id = 'debugPanel';
    panel.innerHTML =
      '<div class="dbg-head"><span>Lumi 动作状态库 v1</span>' +
      '<label class="dbg-auto"><input type="checkbox" id="dbgAuto" checked />导演自动调度</label></div>' +
      '<div class="dbg-live">' +
      '<div>Stance <b id="dbgStance">—</b></div>' +
      '<div>Mood <b id="dbgMood">—</b></div>' +
      '<div>Now <b id="dbgNow">—</b></div>' +
      '<div>Visor <b id="dbgVisor">—</b></div>' +
      '<div class="dbg-history" id="dbgHistory">历史：—</div>' +
      '</div>' +
      '<div class="dbg-body"><div class="dbg-col" id="dbgColLeft"></div><div class="dbg-col" id="dbgColRight"></div></div>';
    document.body.appendChild(panel);
    debugPanel = panel;
    const left = panel.querySelector('#dbgColLeft');
    const right = panel.querySelector('#dbgColRight');
    const autoBox = panel.querySelector('#dbgAuto');
    const stanceEl = panel.querySelector('#dbgStance');
    const moodEl = panel.querySelector('#dbgMood');
    const nowEl = panel.querySelector('#dbgNow');
    const visorEl = panel.querySelector('#dbgVisor');
    const historyEl = panel.querySelector('#dbgHistory');
    const moodLabels = new Map(catalog.moods.map((mood) => [mood.id, mood.label]));

    // 面罩微屏 5 套模式（+ 自动）：验收时一键切换
    const visorSection = debugSection('面罩微屏（5）');
    const visorButtons = [];
    const visorModes = [
      ['eq', 'EQ'],
      ['wave', '声波'],
      ['radar', '雷达'],
      ['ring', '充能环'],
      ['glyph', '情绪符'],
      ['auto', '自动'],
    ];
    for (const [id, label] of visorModes) {
      const btn = debugButton(label, '', () => {
        motion('setVisorMode', id);
        refresh();
      });
      btn.dataset.visor = id;
      btn.title = 'visor · ' + id;
      visorButtons.push(btn);
      visorSection.grid.append(btn);
    }
    left.prepend(visorSection.wrap);

    // Preview uses the live speech/visibility guards and does not mutate stored settings.
    const faceSection = debugSection('面罩表情（' + catalog.moods.length + '）');
    for (const {id, label} of catalog.moods) {
      const btn = debugButton(label, '', () => {
        window.lumiPetVideo?.stop();
        motion('setDirectorAuto', false);
        autoBox.checked = false;
        motion('setStance', 'calm_float', { force: true, lockStance: false });
        motion('setVisorMode', 'auto');
        motion('setMood', id);
        refresh();
      });
      btn.dataset.mood = id;
      faceSection.grid.append(btn);
    }
    left.append(faceSection.wrap);
    const showSection = debugSection('表演特效 · 舞蹈与练功每次轮换');
    for (const [key,label] of [['dance','跳舞'], ['kungfu','练功'], ['sword_dance','舞剑'], ['sword_flight','御剑'], ['stop','停止']]) {
      const btn = debugButton(label, '', () => {
        if (key === 'stop') window.lumiPetVideo.stop();
        else window.lumiPetVideo.preview(key);
      });
      btn.dataset.show = key;
      showSection.grid.append(btn);
    }
    left.prepend(showSection.wrap);

    // 12 Stance
    const stanceSection = debugSection('Stances（' + catalog.stances.length + '）');
    const stanceButtons = [];
    for (const stance of catalog.stances) {
      const btn = debugButton(stance.label, '', () => {
        motion('setStance', stance.id, { force: true });
        window.setTimeout(() => {
          if (debugInputs) syncArmSliders(motion('getDebugState')?.armPose);
        }, 90);
      });
      btn.dataset.stance = stance.id;
      btn.title = stance.id + ' · ' + stance.group;
      stanceButtons.push(btn);
      stanceSection.grid.append(btn);
    }
    left.append(stanceSection.wrap);

    // 10 Sequence
    const seqSection = debugSection('Sequences（10）');
    for (const seq of catalog.sequences) {
      const btn = debugButton(seq.label, '', () => {
        motion('setDirectorAuto', false);
        autoBox.checked = false;
        motion('playSequence', seq.id, { force: true });
      });
      btn.dataset.sequence = seq.id;
      btn.title = seq.id + ' · ' + (seq.duration / 1000).toFixed(1) + 's';
      seqSection.grid.append(btn);
    }
    left.append(seqSection.wrap);

    // 常用 Atom
    const atomSection = debugSection('Atoms（常用）');
    const commonAtoms = [
      'quickNod',
      'doubleNod',
      'lookAround',
      'doubleTake',
      'ponder',
      'listenTilt',
      'cheer',
      'doubleWave',
      'happyWave',
      'stretch',
      'shrug',
      'antennaSweep',
      'tinyHop',
      'danceSpin',
      'proudPuff',
      'winkFlash',
    ];
    const atomById = new Map(catalog.atoms.map((atom) => [atom.id, atom]));
    for (const id of commonAtoms) {
      const atom = atomById.get(id);
      if (!atom) continue;
      const btn = debugButton(atom.id, '', () => {
        motion('setDirectorAuto', false);
        autoBox.checked = false;
        motion('playAtom', id, { force: true, params: { mirror: 1, speed: 1, intensity: 1 } });
      });
      btn.dataset.atom = id;
      btn.title = atom.label + ' · ' + id;
      atomSection.grid.append(btn);
    }
    right.append(atomSection.wrap);

    // 手臂穿模压力测试
    const armSection = document.createElement('div');
    armSection.className = 'dbg-section';
    const armTitle = document.createElement('div');
    armTitle.className = 'dbg-title';
    armTitle.textContent = '手臂穿模压力测试（ARM_LIMITS）';
    const armGrid = document.createElement('div');
    armGrid.className = 'dbg-arm-grid';
    armSection.append(armTitle, armGrid);
    right.append(armSection);

    const limits = catalog.armLimits;
    const defs = [
      ['L', 'lift', 'L 上臂', limits.upper, 1],
      ['L', 'fold', 'L 前臂', limits.forearm, 1],
      ['R', 'lift', 'R 上臂', limits.upper, 1],
      ['R', 'fold', 'R 前臂', limits.forearm, 1],
    ];
    const inputs = {};
    for (const [side, key, label, range, step] of defs) {
      const name = document.createElement('label');
      name.textContent = label;
      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(range.min);
      input.max = String(range.max);
      input.step = String(step);
      input.value = '0';
      const output = document.createElement('output');
      output.textContent = '0';
      input.addEventListener('input', () => {
        motion('setDirectorAuto', false);
        autoBox.checked = false;
        const pose = readArmInputs(inputs);
        const clamped = motion('setArmTestPose', pose);
        if (clamped) syncArmSliders(clamped);
      });
      inputs[side + key] = { input, output, side, key };
      armGrid.append(name, input, output);
    }
    debugInputs = inputs;

    const note = document.createElement('div');
    note.className = 'dbg-note';
    note.textContent = '超出安全包络时自动收敛到最近的安全角度。';
    armSection.append(note);

    const presetGrid = document.createElement('div');
    presetGrid.className = 'dbg-grid';
    for (const preset of catalog.armPresets) {
      const btn = debugButton(preset.label, 'preset', () => {
        motion('setDirectorAuto', false);
        autoBox.checked = false;
        const clamped = motion('setArmTestPose', preset.id);
        if (clamped) syncArmSliders(clamped);
      });
      btn.dataset.preset = preset.id;
      btn.title = preset.label + ' · ' + preset.id;
      presetGrid.append(btn);
    }
    armSection.append(presetGrid);

    autoBox.addEventListener('change', () => {
      motion('setDirectorAuto', autoBox.checked);
    });

    function refresh() {
      if (document.hidden) return;
      const snapshotState = motion('getDebugState');
      if (!snapshotState) return;
      stanceEl.textContent = snapshotState.stance + ' · ' + snapshotState.stanceLabel;
      moodEl.textContent = snapshotState.mood + ' · ' + (moodLabels.get(snapshotState.mood) || '');
      nowEl.textContent = snapshotState.sequence
        ? '剧场 ' + snapshotState.sequence
        : snapshotState.atom
          ? '原子 ' + snapshotState.atom
          : snapshotState.busy
            ? '收尾'
            : '呼吸';
      const history = (snapshotState.history || []).map((entry) => {
        if (entry.kind === 'breath') return '呼吸空档';
        return (entry.kind === 'sequence' ? '剧:' : '原:') + entry.id;
      });
      historyEl.textContent = '历史：' + (history.length ? history.join(' → ') : '—');
      autoBox.checked = !!snapshotState.auto;
      if (visorEl) {
        visorEl.textContent =
          (snapshotState.visorMode || 'off') + (snapshotState.speaking ? ' · 说话' : '');
      }
      for (const btn of visorButtons) {
        btn.classList.toggle(
          'is-active',
          btn.dataset.visor === (snapshotState.visorOverride || 'auto')
        );
      }
      for (const btn of stanceButtons) {
        btn.classList.toggle('is-active', btn.dataset.stance === snapshotState.stance);
      }
      const show = window.lumiPetVideo?.getState()?.family;
      for (const btn of faceSection.grid.children) {
        btn.classList.toggle('is-active', !show && btn.dataset.mood === snapshotState.mood);
      }
      for (const btn of showSection.grid.children) {
        btn.classList.toggle('is-active', btn.dataset.show === show);
      }
      if (debugInputs && !isEditingArmSlider()) syncArmSliders(snapshotState.armPose);
    }

    function loop() {
      refresh();
      debugTimer = window.setTimeout(loop, 380);
    }

    refresh();
    loop();
  }

  function isEditingArmSlider() {
    if (!debugInputs) return false;
    return Object.values(debugInputs).some(({ input }) => input === document.activeElement);
  }

  function readArmInputs(inputs) {
    const shrug = {
      L: debugPose ? debugPose.L.shrug : 0,
      R: debugPose ? debugPose.R.shrug : 0,
    };
    return {
      L: {
        lift: Number(inputs.Llift.input.value),
        fold: Number(inputs.Lfold.input.value),
        shrug: shrug.L,
      },
      R: {
        lift: Number(inputs.Rlift.input.value),
        fold: Number(inputs.Rfold.input.value),
        shrug: shrug.R,
      },
    };
  }

  function syncArmSliders(pose) {
    if (!pose || !debugInputs) return;
    debugPose = {
      L: { ...pose.L },
      R: { ...pose.R },
    };
    for (const side of ['L', 'R']) {
      for (const key of ['lift', 'fold']) {
        const entry = debugInputs[side + key];
        if (!entry) continue;
        const value = Number(pose[side][key]);
        entry.input.value = String(value);
        entry.output.textContent = value.toFixed(0) + '°';
      }
    }
  }

  // ------------------------------------------------------------- Phase 6 · memory & night
  //
  // Additive block: memory snapshot -> next-day opening line, gentle affinity
  // reporting from pokes / touches, and the 23:00–04:59 ambience arc. Nothing
  // here touches the Phase 5 focus integration.

  const p6 = {
    memory: null,
    open: null,
    affinity: 30,
    tier: 'newcomer',
    memoryReady: false,
    nextDaySpoken: false,
    nightMode: null,
  };

  function p6TierOf(value) {
    if (window.LumiPetLines && typeof window.LumiPetLines.affinityTier === 'function') {
      return window.LumiPetLines.affinityTier(value);
    }
    const number = Number(value);
    const safe = Number.isFinite(number) ? Math.max(0, Math.min(100, number)) : 30;
    if (safe < 35) return 'newcomer';
    if (safe < 70) return 'familiar';
    return 'close';
  }

  function applyAffinity(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return p6.affinity;
    p6.affinity = Math.max(0, Math.min(100, number));
    p6.tier = p6TierOf(p6.affinity);
    body.dataset.affinity = p6.tier;
    try {
      window.lumiSpeech?.setAffinity?.(p6.affinity);
    } catch {
      /* speech engine optional */
    }
    return p6.affinity;
  }

  function reportMemoryInteraction(kind) {
    if (!window.lumi || typeof window.lumi.memoryRecord !== 'function') return null;
    try {
      const pending = window.lumi.memoryRecord({ kind });
      if (pending && typeof pending.then === 'function') {
        pending
          .then((result) => {
            if (result && Number.isFinite(result.affinity)) applyAffinity(result.affinity);
          })
          .catch(() => {});
      }
      return pending;
    } catch {
      return null;
    }
  }

  function hasYesterdayContext() {
    const open = p6.open;
    if (!open || open.isNewDay !== true) return false;
    return open.previousCloseHour !== null && open.previousCloseHour !== undefined
      ? true
      : !!open.topArtist || !!open.topTrack;
  }

  function maybeSpeakNextDay() {
    if (!p6.memoryReady || p3.bootGreeted || p6.nextDaySpoken || state.snapLock) return null;
    if (!hasYesterdayContext()) return null;
    const open = p6.open || {};
    const closeHour =
      open.closeHour ||
      (open.previousCloseHour !== null && open.previousCloseHour !== undefined
        ? String(open.previousCloseHour)
        : '');
    const ctx = {
      topArtist: open.topArtist || '',
      topTrack: open.topTrack || '',
      seenDays: open.seenDays || 1,
      previousCloseHour: open.previousCloseHour,
      closeHour,
      affinity: p6.affinity,
      tier: p6.tier,
    };
    if (window.LumiPetLines && typeof window.LumiPetLines.pickNextDaySub === 'function') {
      ctx.sub = window.LumiPetLines.pickNextDaySub(open);
    }
    const result = speak('next_day', ctx, { proactive: true });
    if (result && result.spoken) {
      p6.nextDaySpoken = true;
      // next_day 占用了本次开机首句，boot 不再补话。
      p3.bootGreeted = true;
    }
    return result;
  }

  function applyMemoryPayload(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.data && typeof payload.data === 'object') p6.memory = payload.data;
    if (payload.open && typeof payload.open === 'object') p6.open = payload.open;
    p6.memoryReady = true;
    const affinity =
      payload.data && Number.isFinite(payload.data.affinity) ? payload.data.affinity : payload.affinity;
    applyAffinity(affinity);
    maybeSpeakNextDay();
  }

  // 主进程在桌宠 load 完成后广播快照；memoryGet 是防止广播先于监听注册的兜底。
  try {
    window.lumi.onMemoryState?.(applyMemoryPayload);
  } catch {
    /* preload missing */
  }
  if (window.lumi && typeof window.lumi.memoryGet === 'function') {
    try {
      Promise.resolve(window.lumi.memoryGet()).then(applyMemoryPayload).catch(() => {});
    } catch {
      /* ignore */
    }
  }

  // 戳与摸：每一下都记，主进程负责温和的关系度曲线。
  petWrap.addEventListener(
    'pointerdown',
    (event) => {
      if (!event || event.button !== 0) return;
      if (event.target && event.target.closest && event.target.closest('.hud')) return;
      reportMemoryInteraction('poke');
    },
    { passive: true }
  );

  window.addEventListener('lumi:pet-event', (event) => {
    const detail = event && event.detail && typeof event.detail === 'object' ? event.detail : {};
    const sub = mapPetEvent(detail);
    if (sub === 'head' || sub === 'antenna' || sub === 'core' || sub === 'arm') {
      reportMemoryInteraction('stroke');
    } else if (sub === 'longpress') {
      reportMemoryInteraction('companion');
    }
  });

  // ------------------------------------------------------------- night ambience

  function p6Hour() {
    return new Date(p3Now()).getHours();
  }

  function p6IsNightHour() {
    if (window.LumiPetLines && typeof window.LumiPetLines.isNightModeHour === 'function') {
      return window.LumiPetLines.isNightModeHour(p6Hour());
    }
    const hour = p6Hour();
    return hour >= 23 || hour < 5;
  }

  function p6RestingStance() {
    if (!state.awake || state.playing || state.dragging || focusHoldsPetAwake() || currentActivityName()) return;
    if (motion('getCompanionPhase')?.phase || motion('getDebugState')?.sequence) return;
    const hour = p6Hour();
    const stance = hour >= 1 && hour < 5 ? 'drowsy' : 'daydream';
    try {
      motion('setStance', stance, { force: true });
    } catch {
      /* motion library optional */
    }
  }

  /**
   * Toggle body.night-mode for 23:00–04:59. Exposed for verification so a
   * screenshot can pin the clock to 23:30 without waiting for wall time.
   */
  function applyNightMode(force) {
    const on = p6IsNightHour();
    const changed = on !== p6.nightMode;
    p6.nightMode = on;
    body.classList.toggle('night-mode', on);
    body.dataset.night = on ? '1' : '0';
    document.documentElement.style.setProperty('--night-tempo', on ? '1.25' : '1');
    if (on) {
      const debug = state.snapLock ? null : motion('getDebugState');
      const stance = debug && debug.stance;
      const resting = stance === 'daydream' || stance === 'drowsy' || stance === 'deep_sleep';
      if (!state.snapLock && (changed || force === true || !resting)) p6RestingStance();
    } else if (changed) {
      // Leaving the night window hands control back to the idle director.
      try {
        motion('setDirectorAuto', true);
      } catch {
        /* ignore */
      }
    }
    return on;
  }

  window.setInterval(() => {
    if (state.snapLock) return;
    applyNightMode(false);
  }, 60000);
  schedule(() => applyNightMode(true), 800);

  // Verification / debugging facade (CDP, preview, future tests).
  window.lumiPetPhase6 = {
    applyMemoryPayload,
    applyAffinity,
    refreshNightMode: (force = true) => applyNightMode(force !== false),
    isNightMode: () => body.classList.contains('night-mode'),
    speakNextDay() {
      p6.memoryReady = true;
      p3.bootGreeted = false;
      p6.nextDaySpoken = false;
      return maybeSpeakNextDay();
    },
    setClock(fn) {
      if (typeof fn === 'function') window.__petNow = fn;
      else delete window.__petNow;
    },
    simulateInteraction: (kind) => reportMemoryInteraction(kind),
    getDebugState() {
      return {
        affinity: p6.affinity,
        tier: p6.tier,
        memoryReady: p6.memoryReady,
        nextDaySpoken: p6.nextDaySpoken,
        nightMode: !!p6.nightMode,
        nightClass: body.classList.contains('night-mode'),
        open: p6.open,
        memory: p6.memory,
      };
    },
  };

  // 验证 / 调试扶手（CDP、preview、Phase 7 验收截图都用它，不引入任何常驻调试 UI）。
  window.lumiPetPhase7 = {
    getVolume() {
      return {
        percent: state.volumePercent,
        volume: state.volume,
        muted: state.muted,
        active: body.classList.contains('volume-active'),
        label: volumeLabelEl ? volumeLabelEl.textContent : '',
      };
    },
    setVolume(percent, holdMs) {
      paintVolumeArc(percent);
      showVolumeArc(Number.isFinite(holdMs) ? holdMs : 0);
      return state.volumePercent;
    },
    holdVolume(ms) {
      showVolumeArc(Number.isFinite(ms) ? ms : 6000);
      return state.volumePercent;
    },
    wheel(direction, times = 1) {
      const count = Math.max(1, Math.min(20, Math.round(Number(times) || 1)));
      for (let i = 0; i < count; i += 1) nudgeVolume(direction < 0 ? -1 : 1);
      return state.volumePercent;
    },
    singAlong(payload) {
      return singAlongFromLyrics(payload || { line: '验收：这一句在跟唱', playing: true });
    },
    say(text, mood) {
      return window.lumiBubble?.show?.({ text: String(text || ''), mood: mood || 'idle' }, { holdMs: 8000, allowSleeping: true }) || false;
    },
    speak(text) {
      return speakCompanionLine(text, { speak: true, text });
    },
    companionPhase(phase) {
      if (!state.awake) wakeUp(true);
      const applied = window.lumiMotion?.setCompanionPhase?.(phase) || false;
      if (phase === 'searching') setStatus('正在全网查资料…');
      else if (phase === 'thinking') setStatus('思考中…');
      else if (phase === 'done') setStatus(state.playing ? '在听歌' : '待机中');
      return applied;
    },
    presenceSleep: () => forcePresenceSleep(),
    presenceWake: () => resumeFromPresence(),
    getDebugState() {
      const motionState = motion('getDebugState') || null;
      return {
        volume: state.volumePercent,
        muted: state.muted,
        volumeActive: body.classList.contains('volume-active'),
        presenceAsleep: body.classList.contains('presence-asleep'),
        voiceEnabled: state.voiceEnabled,
        voices: speechVoices.length,
        lastSingLine,
        stance: motionState ? motionState.stance : '',
        sequence: motionState ? motionState.sequence : null,
      };
    },
  };

  // === Pack A · activities & sfx ===
  //
  // 生活化道具活动（敲木鱼 / 打字工作 / 扫地整理 / 捧杯休息）、极轻 WebAudio
  // 拟声、木鱼功德记忆。全部增量逻辑，不改动任何既有播放器控制路径：
  //  - 消费可选的 window.lumi.onPetActivity（包 B 会在 main/preload 接通）
  //  - 监听 onPetSettings 的 sfxEnabled / dnd，统一喂给 pet-sfx 门控
  //  - 木鱼态下单点桌宠 = 手敲木鱼（不误触播放/暂停），双击仍打开播放器
  //  - 番茄钟进入 breaking 自动切 charging_sip 陪着歇；focusing 可选打字工作

  const packA = {
    sfxEnabled: true,
    dnd: false,
    meritTaps: 0,
    activity: null,
    focusPhase: 'idle',
    focusTyping: false,
    lastMeritAt: 0,
  };

  const ACTIVITY_META = [
    ['wooden_fish', '敲木鱼'],
    ['charging_sip', '捧杯休息'],
  ];

  // 飘字偶尔换口味：功德为主，偶尔穿插心静 / 焦虑 -1 / Bug -1。
  const MERIT_LINES = [
    ['功德 +1', 'gold', 0.68],
    ['心静 +1', 'gold', 0.16],
    ['焦虑 -1', 'cyan', 0.1],
    ['Bug -1', 'cyan', 0.06],
  ];

  function sfxEngine() {
    try {
      return window.LumiPetSfx && typeof window.LumiPetSfx.defaultSfx === 'function'
        ? window.LumiPetSfx.defaultSfx()
        : null;
    } catch {
      return null;
    }
  }

  function playSfx(name) {
    try {
      const engine = sfxEngine();
      if (engine && typeof engine.play === 'function') engine.play(name);
    } catch {
      /* 声音永远不是主功能 */
    }
  }

  function applySfxSettings(settings) {
    const next = settings && typeof settings === 'object' ? settings : {};
    if (next.sfxEnabled !== undefined) packA.sfxEnabled = !!next.sfxEnabled;
    if (next.dnd !== undefined) packA.dnd = !!next.dnd;
    try {
      sfxEngine()?.configure?.({ enabled: packA.sfxEnabled, dnd: packA.dnd });
    } catch {
      /* optional bridge */
    }
  }

  function pickMeritLine() {
    const roll = Math.random();
    let acc = 0;
    for (const [line, tone, weight] of MERIT_LINES) {
      acc += weight;
      if (roll <= acc) return { line, tone };
    }
    return { line: MERIT_LINES[0][0], tone: MERIT_LINES[0][1] };
  }

  // 功德飘字借 HTML 层 #particles：SVG 内做文字动画会让整张矢量图每帧重栅格化。
  function spawnMeritText(line, tone) {
    if (!particles || document.hidden || reduceMotion) return false;
    if (particles.childElementCount >= PARTICLE_MAX) return false;
    const el = document.createElement('span');
    el.className = 'particle merit' + (tone === 'cyan' ? ' alt' : '');
    el.style.setProperty('--l', (34 + Math.random() * 20).toFixed(1) + 'px');
    el.style.setProperty('--t', (86 + Math.random() * 8).toFixed(1) + 'px');
    el.style.setProperty('--dx', (-2 + Math.random() * 12).toFixed(1) + 'px');
    el.style.setProperty('--dy', (-19 - Math.random() * 8).toFixed(1) + 'px');
    el.style.setProperty('--dur', (1.25 + Math.random() * 0.35).toFixed(2) + 's');
    el.style.setProperty('--delay', (Math.random() * 0.08).toFixed(2) + 's');
    el.style.setProperty('--rot', ((Math.random() - 0.5) * 12).toFixed(0) + 'deg');
    el.style.setProperty('--sc', (0.9 + Math.random() * 0.16).toFixed(2));
    el.textContent = line;
    particles.appendChild(el);
    const cleanup = () => el.remove();
    el.addEventListener('animationend', cleanup, { once: true });
    el.addEventListener('animationcancel', cleanup, { once: true });
    return true;
  }

  function currentActivityName() {
    const info = motion('getActivity') || motion('getDebugState') || {};
    return info && info.activity ? String(info.activity) : '';
  }

  function startPackActivity(name, options = {}) {
    const applied = motion('setActivity', name, options);
    if (!applied) return false;
    packA.activity = name;
    if (options.speak === true) {
      const label = ACTIVITY_META.find(([id]) => id === name);
      speak('interact', { sub: name }, { proactive: false });
      if (label && !hasSpeech()) showTrackBubble(label[1], 2200);
    }
    return true;
  }

  function stopPackActivity(options = {}) {
    const stopped = motion('stopActivity', options);
    packA.activity = '';
    return !!stopped;
  }

  function tapWoodenFish(source = 'manual') {
    const result = motion('tapWoodenFish', { auto: source === 'auto' });
    return !!(result && result.ok);
  }

  // 每次敲击（自动节拍 + 手敲）都记一笔功德：计数与关系度都在主进程落盘。
  window.addEventListener('lumi:pet-woodfish-tap', (event) => {
    const detail = event && event.detail && typeof event.detail === 'object' ? event.detail : {};
    packA.meritTaps += 1;
    packA.lastMeritAt = now();
    reportMemoryInteraction('wooden_fish');
    const picked = pickMeritLine();
    spawnMeritText(picked.line, picked.tone);
    if (detail.auto !== true && packA.meritTaps % 9 === 0) playSfx('chime');
  });

  // 木鱼态下的单击：手敲木鱼而不是播放/暂停。双击（dblclick）仍然打开播放器。
  function packATapIntercept() {
    if (state.snapLock) return false;
    if (currentActivityName() !== 'wooden_fish') return false;
    return tapWoodenFish('manual');
  }

  // 摸头 / 戳天线各配一声极轻拟声，音量低到只有凑近才听得出。
  window.addEventListener('lumi:pet-event', (event) => {
    const detail = event && event.detail && typeof event.detail === 'object' ? event.detail : {};
    const sub = mapPetEvent(detail);
    if (sub === 'head') playSfx('pet_head');
    else if (sub === 'antenna') playSfx('poke_antenna');
  });

  // 第一次用户手势里解锁 AudioContext：之后的自动节拍才能真的响。
  document.addEventListener(
    'pointerdown',
    () => {
      try {
        sfxEngine()?.unlock?.();
      } catch {
        /* 解锁失败就静音运行 */
      }
    },
    { once: true, passive: true }
  );

  function normalizeActivityName(raw) {
    const key = String(raw == null ? '' : raw)
      .trim()
      .toLowerCase()
      .replace(/^activity[-_:]/, '')
      .replace(/[-_\s]/g, '_');
    if (!key) return null;
    const map = {
      wooden_fish: 'wooden_fish',
      woodenfish: 'wooden_fish',
      woodfish: 'wooden_fish',
      fish: 'wooden_fish',
      charging_sip: 'charging_sip',
      charging: 'charging_sip',
      sip: 'charging_sip',
      charging_sip_: 'charging_sip',
      stop: '',
      none: '',
      auto: '',
      idle: '',
      activity_stop: '',
      activitystop: '',
    };
    return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
  }

  function applyExternalActivity(payload) {
    const raw =
      typeof payload === 'string'
        ? payload
        : payload && typeof payload === 'object'
          ? payload.activity || payload.action || payload.name || payload.id || ''
          : '';
    const name = normalizeActivityName(raw);
    if (name === null) { if (window.LumiPetVideoActions.isAction(raw)) stopPackActivity(); return false; }
    if (!name) return stopPackActivity();
    return startPackActivity(name);
  }

  try {
    window.lumi.onPetActivity?.((payload) => {
      try {
        applyExternalActivity(payload);
      } catch {
        /* 活动桥接失败不影响播放器 */
      }
    });
  } catch {
    /* preload 还没有 onPetActivity（包 B 接通前） */
  }

  try {
    window.lumi.onPetSettings?.((settings) => applySfxSettings(settings));
  } catch {
    /* preload missing */
  }

  // 番茄钟：breaking 自动捧杯歇着；focusing 可选切打字工作（默认关，调试栏可开）。
  function applyFocusActivity(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    const phase = String(snapshot.phase || 'idle');
    const event = String(snapshot.event || '');
    const previous = packA.focusPhase;
    packA.focusPhase = phase;
    if (previous === 'breaking' && phase !== 'breaking' && currentActivityName() === 'charging_sip') {
      stopPackActivity();
    }
    if (phase === 'breaking') {
      if (previous === phase) return;
      // 等 Phase 5 的姿态恢复跑完再切，避免两边互相覆盖。
      schedule(() => {
        if (packA.focusPhase !== 'breaking') return;
        startPackActivity('charging_sip', { lockStance: false });
        playSfx('chime');
      }, 160);
      return;
    }
    if (phase === 'focusing') return;
  }

  try {
    window.lumi.onFocusState?.((snapshot) => {
      try {
        applyFocusActivity(snapshot);
      } catch {
        /* ignore */
      }
    });
  } catch {
    /* preload missing */
  }

  // --pet-preview 调试栏：生活活动（4）+ 手敲一下 + 音效开关。
  function mountActivityDebugPanel() {
    if (!isPreview || !debugPanel) return;
    const columns = debugPanel.querySelectorAll('.dbg-col');
    if (!columns.length) return;
    const section = debugSection('生活活动（2）');
    for (const [id, label] of ACTIVITY_META) {
      const btn = debugButton(label, '', () => {
        motion('setDirectorAuto', false);
        startPackActivity(id, { lockStance: true, speak: true });
        window.setTimeout(() => {
          if (debugInputs) syncArmSliders(motion('getDebugState')?.armPose);
        }, 90);
      });
      btn.dataset.activity = id;
      btn.title = 'activity · ' + id;
      section.grid.append(btn);
    }
    const tapBtn = debugButton('手敲一下', 'preset', () => {
      if (currentActivityName() !== 'wooden_fish') {
        startPackActivity('wooden_fish', { lockStance: true });
      }
      window.setTimeout(() => tapWoodenFish('manual'), 80);
    });
    tapBtn.dataset.activity = 'tap';
    tapBtn.title = 'tap · wooden_fish';
    section.grid.append(tapBtn);
    const stopBtn = debugButton('收道具', '', () => {
      stopPackActivity();
    });
    stopBtn.dataset.activity = 'stop';
    section.grid.append(stopBtn);
    const sfxBtn = debugButton('音效：开', '', (button) => {
      packA.sfxEnabled = !packA.sfxEnabled;
      try {
        sfxEngine()?.configure?.({ enabled: packA.sfxEnabled, dnd: packA.dnd });
      } catch {
        /* ignore */
      }
      button.textContent = packA.sfxEnabled ? '音效：开' : '音效：关';
      button.classList.toggle('is-active', packA.sfxEnabled === false);
    });
    sfxBtn.dataset.activity = 'sfx';
    section.grid.append(sfxBtn);
    columns[0].append(section.wrap);
  }

  // 验收 / CDP 扶手：不引入任何常驻 UI。
  window.lumiPetPhaseA = {
    setActivity: (name, options) => applyExternalActivity(typeof name === 'string' ? name : name),
    start: (name) => startPackActivity(name, { lockStance: true, speak: false }),
    stop: () => stopPackActivity(),
    tapWoodenFish: () => tapWoodenFish('manual'),
    setSfx: (patch) => applySfxSettings(patch || {}),
    setDnd: (value) => applySfxSettings({ dnd: value }),
    setFocusTyping: (value) => {
      packA.focusTyping = false;
      return packA.focusTyping;
    },
    mountDebugPanel: () => mountActivityDebugPanel(),
    getDebugState() {
      const motionState = motion('getDebugState') || {};
      return {
        activity: motionState.activity || '',
        prop: motionState.prop || 'none',
        woodenFishTaps: motionState.woodenFishTaps || 0,
        sessionTaps: packA.meritTaps,
        stance: motionState.stance || '',
        mood: motionState.mood || '',
        sfx: sfxEngine()?.getState?.() || null,
        sfxEnabled: packA.sfxEnabled,
        dnd: packA.dnd,
        focusPhase: packA.focusPhase,
        focusTyping: packA.focusTyping,
        meritLines: MERIT_LINES.map(([line]) => line),
      };
    },
  };

  // ------------------------------------------------------------- boot

  // The pet is awake as soon as the app starts. It only dozes off after two
  // minutes without interaction.
  state.awake = true;
  setClass('sleeping', false);
  setClass('awake', true);
  paintVolumeArc(state.volume * 100);
  showHint();
  motion('wake');
  startBlinking();
  scheduleSleepCheck();
  buildDebugPanel();
  mountSpeechDebugPanel();
  mountActivityDebugPanel();
  schedule(() => {
    if (!state.awake) applyHitTest();
  }, 600);

  // === Pack B · patrol & edge peek ===
  // 桌宠「屏幕来回穿梭 + 贴边偷看 + 小日子活动」的渲染侧。
  // 严格只在本区块内工作：不改 pet.html / pet.css / pet-motion*.js，
  // 样式通过同源动态 <link> 注入 pet-patrol.css（CSP 允许 default-src 'self'）。

  (function mountPatrolStyles() {
    try {
      if (document.querySelector('link[data-lumi-pack-b]')) return;
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = 'pet-patrol.css';
      link.dataset.lumiPackB = '1';
      document.head.appendChild(link);
    } catch {
      /* 样式加载失败不影响交互逻辑 */
    }
  })();

  const pbp = {
    mode: 'idle',
    direction: '',
    side: '',
    activity: 'auto',
    activityTimer: 0,
    holds: new Set(),
    last: null,
  };

  const PBP_ACTIVITY_CLASSES = [
    'activity-wooden-fish',
    'activity-charging-sip',
  ];

  const PBP_ACTIVITY_NAMES = {
    'wooden-fish': 'wooden_fish',
    wooden_fish: 'wooden_fish',
    'charging-sip': 'charging_sip',
    charging_sip: 'charging_sip',
    stop: 'auto',
    auto: 'auto',
  };

  /** 礼让上报：只在状态真正变化时发一次 IPC，避免悬停抖动刷屏。 */
  function setPatrolHold(reason, active) {
    const key = String(reason || 'pointer');
    const next = !!active;
    const had = pbp.holds.has(key);
    if (next) pbp.holds.add(key);
    else pbp.holds.delete(key);
    if (had === next) return;
    try {
      window.lumi.petPatrolPause?.({ active: next, reason: key });
    } catch {
      /* preload missing */
    }
  }

  function releasePatrolHolds() {
    for (const reason of Array.from(pbp.holds)) setPatrolHold(reason, false);
  }

  /**
   * 消费主进程的 pet:patrol-state：
   * walking + direction -> patrol-left / patrol-right（±6° 前倾）
   * peeking + side      -> edge-peek-left / edge-peek-right（侧身探头）
   */
  function applyPatrolState(payload) {
    const data = payload && typeof payload === 'object' ? payload : {};
    const mode = typeof data.mode === 'string' ? data.mode : data.paused ? 'paused' : 'idle';
    const direction = data.direction === 'left' || data.direction === 'right' ? data.direction : '';
    const side = data.side === 'left' || data.side === 'right' ? data.side : '';
    pbp.mode = mode;
    pbp.direction = direction;
    pbp.side = side;
    body.classList.toggle('patrol-left', mode === 'walking' && direction === 'left');
    body.classList.toggle('patrol-right', mode === 'walking' && direction === 'right');
    body.classList.toggle('edge-peek-left', mode === 'peeking' && side === 'left');
    body.classList.toggle('edge-peek-right', mode === 'peeking' && side === 'right');
    body.dataset.patrol = mode;
    body.dataset.patrolDirection = direction;
    body.dataset.patrolReason = typeof data.reason === 'string' ? data.reason : '';
    pbp.last = {
      mode,
      direction,
      side,
      reason: body.dataset.patrolReason,
      x: Number(data.x) || 0,
      y: Number(data.y) || 0,
      width: Number(data.width) || 0,
      height: Number(data.height) || 0,
      at: Number(data.at) || 0,
    };
    return getPatrolDebugState();
  }

  function clearActivityClasses() {
    for (const cls of PBP_ACTIVITY_CLASSES) body.classList.remove(cls);
    body.dataset.activity = 'auto';
  }

  /** 消费主进程的 pet:activity：敲木鱼 / 敲代码 / 扫地 / 捧杯 / 自动。 */
  function applyPetActivity(payload) {
    const data = payload && typeof payload === 'object' ? payload : { activity: payload };
    const raw = String(data.activity || 'auto').trim().toLowerCase();
    const name = PBP_ACTIVITY_NAMES[raw] || 'auto';
    if (pbp.activityTimer) {
      window.clearTimeout(pbp.activityTimer);
      pbp.activityTimer = 0;
    }
    clearActivityClasses();
    pbp.activity = name;
    if (name === 'auto') return name;
    body.classList.add('activity-' + name.replace(/_/g, '-'));
    body.dataset.activity = name;
    const durationMs = Number(data.durationMs);
    if (Number.isFinite(durationMs) && durationMs > 0) {
      pbp.activityTimer = window.setTimeout(() => {
        pbp.activityTimer = 0;
        applyPetActivity({ activity: 'auto' });
      }, Math.min(60000, Math.max(200, durationMs)));
    }
    return name;
  }

  function getPatrolDebugState() {
    return {
      mode: pbp.mode,
      direction: pbp.direction,
      side: pbp.side,
      activity: pbp.activity,
      holds: Array.from(pbp.holds),
      last: pbp.last,
      classes: Array.from(body.classList).filter((cls) =>
        /^(patrol|edge-peek|activity)-/.test(cls)
      ),
      stylesSheet: !!document.querySelector('link[data-lumi-pack-b]'),
      styleSheetLoaded: !!(
        document.querySelector('link[data-lumi-pack-b]') &&
        document.querySelector('link[data-lumi-pack-b]').sheet
      ),
      bounds: {
        x: window.screenX,
        y: window.screenY,
        outerWidth: window.outerWidth,
        outerHeight: window.outerHeight,
      },
    };
  }

  // 悬停 / 按下 / 长按 / 睡眠：任一成立就请主进程平滑停步。
  petWrap.addEventListener('pointerenter', () => setPatrolHold('hover', true));
  petWrap.addEventListener('pointerleave', () => setPatrolHold('hover', false));
  petWrap.addEventListener('pointerdown', (e) => {
    if (e.button === 0) setPatrolHold('press', true);
  });
  window.addEventListener('pointerup', () => setPatrolHold('press', false));
  window.addEventListener('pointercancel', () => setPatrolHold('press', false));

  window.addEventListener('lumi:pet-event', (event) => {
    const detail = event && event.detail && typeof event.detail === 'object' ? event.detail : {};
    if (detail.type === 'longpress_start') setPatrolHold('long-press', true);
    else if (detail.type === 'longpress_end') setPatrolHold('long-press', false);
  });

  // 睡眠时安静陪着：只观察 body class 变化，不新增轮询定时器。
  try {
    const sleepObserver = new MutationObserver(() => {
      setPatrolHold('sleeping', body.classList.contains('sleeping'));
    });
    sleepObserver.observe(body, { attributes: true, attributeFilter: ['class'] });
    if (body.classList.contains('sleeping')) setPatrolHold('sleeping', true);
  } catch {
    /* MutationObserver 不可用时退化为不礼让睡眠，功能仍可用 */
  }

  window.addEventListener('pagehide', releasePatrolHolds);

  try {
    window.lumi.onPetPatrolState?.((payload) => applyPatrolState(payload));
  } catch {
    /* preload missing */
  }
  try {
    window.lumi.onPetActivity?.((payload) => applyPetActivity(payload));
  } catch {
    /* preload missing */
  }
  // 兜底拉一次当前活动态：广播若早于监听注册也不会漏。
  try {
    Promise.resolve(window.lumi.petActivity?.())
      .then((payload) => {
        if (payload) applyPetActivity(payload);
      })
      .catch(() => {});
  } catch {
    /* ignore */
  }

  // 轻拟声音效开关与桌面漫步开关落到 body 上，包 A 的音效层 / 本区块都可读。
  try {
    window.lumi.onPetSettings?.((settings) => {
      const sfxOn = !!(settings && settings.sfxEnabled);
      body.classList.toggle('sfx-enabled', sfxOn);
      body.dataset.sfx = sfxOn ? '1' : '0';
      body.dataset.patrolEnabled = '0';
    });
  } catch {
    /* preload missing */
  }

  // 验证扶手：CDP / 验收截图可以固定姿态，不影响真实状态机。
  // Local, silent video performances: no desktop window movement.
  const videoActions = window.LumiPetVideoActions;
  const videoPlayer = videoActions.createPlayer({
    video: document.getElementById('petActionVideo'),
    body,
    canPlay: (manual,kind) => !document.hidden && !state.snapLock && !state.dragging &&
      !voiceInputActive && voiceOutput.status() === "idle" && !p5.suppressDnd && !p5.suppressFocus &&
      !body.classList.contains('presence-asleep') &&
      (manual || (!reduceMotion && !p6.nightMode && !body.classList.contains('sleeping') &&
        (motion('allowsAutomaticVideo',kind) ?? !currentActivityName()))),
    wake: () => { if (!state.awake) wakeUp(true); },
    onActive:(active,kind)=>motion('setVideoPerformanceActive',active,kind),
  });
  let motionPlaying = false, motionPlayerSeen = false, motionFocus = 'idle', motionFocusSeen = false;
  let motionCompanionBusy = false, motionVoiceBusy = false;
  let autoEpoch = 0;
  const automatic = (event, delay) => {
    const epoch = autoEpoch;
    window.setTimeout(() => {
      if (epoch !== autoEpoch || motionCompanionBusy || motionVoiceBusy || voiceInputActive) return;
      if (event.kind === 'music-start' && !motionPlaying) return;
      videoPlayer.trigger(event);
    }, delay);
  };
  const cancelVideo = () => { autoEpoch++; videoPlayer.stop(); };
  window.lumi.onState?.((payload) => {
    const playing = !!payload?.playing;
    if (motionPlayerSeen && playing && !motionPlaying) automatic({kind:'music-start'}, 2400);
    if (!playing && motionPlaying) videoPlayer.cancelFamily('dance');
    motionPlayerSeen = true;
    motionPlaying = playing;
  });
  window.lumi.onFocusState?.((payload) => {
    if (motionFocusSeen && motionFocus === 'focusing' && payload?.event === 'complete')
      automatic({kind:'focus-complete'}, 6400);
    motionFocusSeen = true;
    motionFocus = String(payload?.phase || 'idle');
    if (motionFocus === 'focusing') cancelVideo();
  });
  window.lumi.onPetMotionEvent?.((event) => automatic(event, 7600));
  window.lumi.onPetActivity?.((payload) => {
    const name = payload?.activity || '';
    if (videoActions.isAction(name)) {
      autoEpoch++;
      if (!motionCompanionBusy && !motionVoiceBusy) videoPlayer.trigger({kind:'manual',action:name});
    } else cancelVideo();
  });
  window.lumi.onPetCompanionPhase?.((payload) => {
    motionCompanionBusy = ['thinking','searching','executing'].includes(payload?.phase);
    if (motionCompanionBusy) cancelVideo();
  });
  window.lumi.onVoicePhase?.((payload) => {
    motionVoiceBusy = ['listening','transcribing'].includes(payload?.phase);
    if (motionVoiceBusy) cancelVideo();
  });
  window.lumi.onPetSettings?.((settings) => { if (settings?.dnd) cancelVideo(); });
  window.lumi.onPetSay?.(() => { if (voiceOutput.status() !== 'idle') cancelVideo(); });
  window.addEventListener('pagehide', cancelVideo);
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancelVideo(); });
  motionQuery?.addEventListener?.('change', () => { if (reduceMotion) cancelVideo(); });
  petWrap.addEventListener('pointerdown', cancelVideo, {capture:true});
  const videoObserver = new MutationObserver(() => {
    const active = videoPlayer.getState();
    if (active && (body.classList.contains('presence-asleep') || body.classList.contains('dragging') || (!active.manual && p6.nightMode))) cancelVideo();
  });
  videoObserver.observe(body,{attributes:true,attributeFilter:['class']});
  window.lumiPetVideo = { getState: videoPlayer.getState, stop: cancelVideo,
    preview: (name) => isPreview && videoPlayer.trigger({kind:'manual',action:name}) };
  window.lumiPetPatrol = {
    applyState: (payload) => applyPatrolState(payload || {}),
    applyActivity: (payload) => applyPetActivity(payload || {}),
    hold: (reason, active) => setPatrolHold(reason, active),
    releaseHolds: () => releasePatrolHolds(),
    getState: () => getPatrolDebugState(),
  };
})();
