'use strict';

/* ---------------------------------------------------------------
   Lumi · speech bubble controller (Phase 3)

   - typewriter reveal (auto-falls back to a plain fade under
     prefers-reduced-motion), clean replacement with zero stale timers
   - two-line graceful wrapping inside the 260px pet window, floating
     above the robot head
   - mood dot colour + optional single quick-action button
   - click-through by default; the host window only becomes clickable
     while the pointer hovers the action button (hitTest)
   - "speaking" body class + window.lumiMotion.setSpeaking() hook while
     the typewriter runs, driving the chest/side light lip-sync

   Exposes window.lumiBubble.
---------------------------------------------------------------- */

(function initPetBubble() {
  if (typeof document === 'undefined') return;

  const HOLD_MIN = 2600;
  const HOLD_MAX = 5200;
  const HOLD_PER_CHAR = 70;
  const FADE_MS = 340;
  const TYPE_BASE_MS = 38;
  const TYPE_PUNCT_MS = 150;
  const MOODS = ['idle', 'happy', 'sulky', 'late_night', 'focus'];

  const dom = {
    hud: document.getElementById('hud'),
    bubble: document.getElementById('bubble'),
    text: document.getElementById('statusText'),
    action: document.getElementById('bubbleAction'),
  };
  if (!dom.hud || !dom.bubble || !dom.text) return;

  if (!dom.action) {
    dom.action = document.createElement('button');
    dom.action.type = 'button';
    dom.action.className = 'bubble-action';
    dom.action.id = 'bubbleAction';
    dom.bubble.appendChild(dom.action);
  }

  const state = {
    visible: false,
    speaking: false,
    typing: false,
    text: '',
    mood: 'idle',
    action: null,
    scene: '',
    holdMs: 0,
    token: 0,
    displayName: 'Lumi',
    reducedMotion: false,
  };

  let typeTimer = 0;
  let holdTimer = 0;
  let hideTimer = 0;
  let speakingApplied = false;

  const motionQuery =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
  if (motionQuery) {
    state.reducedMotion = !!motionQuery.matches;
    const onChange = (event) => {
      state.reducedMotion = !!event.matches;
      if (state.reducedMotion && state.typing) finishTyping();
    };
    if (typeof motionQuery.addEventListener === 'function') motionQuery.addEventListener('change', onChange);
    else if (typeof motionQuery.addListener === 'function') motionQuery.addListener(onChange);
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function cleanText(value) {
    if (value === undefined || value === null) return '';
    return String(value)
      .replace(/\s+/g, ' ')
      .replace(/\{name\}/g, state.displayName)
      .replace(/\{[a-zA-Z0-9_]+\}/g, '')
      .trim();
  }

  function clearTimers() {
    window.clearTimeout(typeTimer);
    window.clearTimeout(holdTimer);
    window.clearTimeout(hideTimer);
    typeTimer = 0;
    holdTimer = 0;
    hideTimer = 0;
  }

  function setSpeaking(on) {
    if (speakingApplied === !!on) return;
    speakingApplied = !!on;
    state.speaking = !!on;
    document.body.classList.toggle('speaking', !!on);
    try {
      window.lumiMotion?.setSpeaking?.(!!on);
    } catch {
      /* motion library is optional; lights still work from CSS */
    }
  }

  function setAction(action) {
    const valid =
      action && typeof action === 'object'
        ? {
            id: action.id === undefined || action.id === null ? 'action' : String(action.id),
            label:
              action.label === undefined || action.label === null || !String(action.label).trim()
                ? '知道了'
                : String(action.label).trim(),
          }
        : null;
    state.action = valid;
    if (!valid) {
      dom.action.hidden = true;
      dom.action.textContent = '';
      dom.action.classList.remove('action-hot');
      dom.bubble.classList.remove('has-action');
      return;
    }
    dom.action.hidden = false;
    dom.action.textContent = valid.label;
    dom.action.setAttribute('aria-label', valid.label);
    dom.bubble.classList.add('has-action');
  }

  function holdFor(text) {
    return Math.round(clamp(HOLD_MIN + text.length * HOLD_PER_CHAR, HOLD_MIN, HOLD_MAX));
  }

  function scheduleHide() {
    window.clearTimeout(holdTimer);
    window.clearTimeout(hideTimer);
    holdTimer = window.setTimeout(() => {
      holdTimer = 0;
      if (!state.visible) return;
      if (dom.action.matches(':focus, :hover')) {
        scheduleHide();
        return;
      }
      state.visible = false;
      dom.hud.inert = true;
      document.body.classList.remove('hud-on');
      notifyVisibility();
      hideTimer = window.setTimeout(() => {
        hideTimer = 0;
        dom.action.classList.remove('action-hot');
      }, FADE_MS);
    }, state.holdMs);
  }

  function finishTyping() {
    state.typing = false;
    window.clearTimeout(typeTimer);
    typeTimer = 0;
    dom.text.textContent = state.text;
    setSpeaking(false);
    scheduleHide();
  }

  function startTypewriter(token) {
    if (state.reducedMotion) {
      // 自动降级：不做逐字、不驱动灯光，直接淡入。
      setSpeaking(false);
      finishTyping();
      return;
    }
    setSpeaking(true);
    const text = state.text;
    let index = 0;
    const step = () => {
      typeTimer = 0;
      if (token !== state.token || !state.visible) return;
      index += 1;
      dom.text.textContent = text.slice(0, index);
      if (index >= text.length) {
        finishTyping();
        return;
      }
      const previous = text.charAt(index - 1);
      const delay = /[，。！？、；：,.!?;:]/.test(previous)
        ? TYPE_PUNCT_MS
        : previous === ' '
          ? Math.round(TYPE_BASE_MS * 0.7)
          : TYPE_BASE_MS;
      typeTimer = window.setTimeout(step, delay);
    };
    dom.text.textContent = '';
    step();
  }

  function notifyVisibility() {
    try {
      window.dispatchEvent(new CustomEvent('lumi:bubble-state', { detail: { visible: state.visible } }));
    } catch {
      /* CustomEvent is available in Electron; never block the UI */
    }
  }

  /**
   * @param {object|string} payload { id, scene, text, mood, action }
   * @param {object} [options] { holdMs?, allowSleeping?, instant? }
   * @returns {boolean} whether the bubble was shown
   */
  function show(payload, options) {
    const input = typeof payload === 'string' ? { text: payload } : payload;
    const opts = options && typeof options === 'object' ? options : {};
    const text = cleanText(input && input.text);
    if (!text) {
      hide();
      return false;
    }
    if (document.hidden || document.body.classList.contains('presence-asleep')) return false;
    if (!opts.allowSleeping && document.body.classList.contains('sleeping')) return false;

    // Any new sentence invalidates the old typewriter / hold / fade chain.
    state.token += 1;
    clearTimers();
    setSpeaking(false);

    state.text = text;
    state.mood = MOODS.includes(input && input.mood) ? input.mood : 'idle';
    state.scene = input && input.scene ? String(input.scene) : '';
    state.visible = true;
    dom.hud.inert = false;
    state.typing = !state.reducedMotion;
    state.holdMs =
      Number.isFinite(opts.holdMs) && opts.holdMs > 0
        ? Math.round(opts.holdMs)
        : holdFor(text);

    dom.bubble.dataset.mood = state.mood;
    dom.bubble.setAttribute('aria-label', text);
    dom.text.textContent = state.reducedMotion ? text : '';
    setAction(input && input.action);
    document.body.classList.add('hud-on');

    if (opts.instant) finishTyping();
    else startTypewriter(state.token);
    notifyVisibility();
    return true;
  }

  function hide() {
    state.token += 1;
    clearTimers();
    setSpeaking(false);
    state.visible = false;
    dom.hud.inert = true;
    state.typing = false;
    dom.action.classList.remove('action-hot');
    document.body.classList.remove('hud-on');
    notifyVisibility();
  }

  function isSpeaking() {
    return state.speaking;
  }

  function isVisible() {
    return state.visible;
  }

  function hitTest(point) {
    if (!state.visible || !state.action || dom.action.hidden || !point) return false;
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return false;
    const rect = dom.action.getBoundingClientRect();
    const inside =
      point.x >= rect.left - 2 &&
      point.x <= rect.right + 2 &&
      point.y >= rect.top - 2 &&
      point.y <= rect.bottom + 2;
    dom.action.classList.toggle('action-hot', inside);
    return inside;
  }

  function getState() {
    return {
      visible: state.visible,
      speaking: state.speaking,
      typing: state.typing,
      text: state.text,
      shownText: dom.text.textContent,
      mood: state.mood,
      scene: state.scene,
      action: state.action ? { ...state.action } : null,
      holdMs: state.holdMs,
      reducedMotion: state.reducedMotion,
      displayName: state.displayName,
    };
  }

  function getLayout() {
    const bubbleRect = dom.bubble.getBoundingClientRect();
    const textRect = dom.text.getBoundingClientRect();
    const style = window.getComputedStyle(dom.text);
    const lineHeight = parseFloat(style.lineHeight) || 17;
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      bubble: bubbleRect.toJSON(),
      text: textRect.toJSON(),
      dot: dom.bubble.querySelector('.status-dot')?.getBoundingClientRect().toJSON() || null,
      action: dom.action.hidden ? null : dom.action.getBoundingClientRect().toJSON(),
      lineHeight,
      lines: Math.max(1, Math.round(textRect.height / lineHeight)),
      motion: window.getComputedStyle(dom.bubble).transform,
    };
  }

  function setDisplayName(name) {
    const next = name === undefined || name === null ? '' : String(name).trim();
    state.displayName = next || 'Lumi';
    return state.displayName;
  }

  function configure(options) {
    if (!options || typeof options !== 'object') return;
    if (options.displayName !== undefined) setDisplayName(options.displayName);
  }

  dom.action.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!state.visible || !state.action) return;
    const detail = {
      action: state.action ? { ...state.action } : null,
      id: state.action ? state.action.id : '',
      scene: state.scene,
      text: state.text,
    };
    // Hide first so a follow-up bubble dispatched by the host is not
    // immediately torn down by our own dismiss.
    hide();
    try {
      window.dispatchEvent(new CustomEvent('lumi:bubble-action', { detail }));
    } catch {
      /* CustomEvent is available in Electron; never block the UI */
    }
  });

  dom.action.addEventListener('pointerdown', (event) => {
    event.stopPropagation();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hide();
  });

  // Sleeping means off: no residual typewriter, no stray light pulse.
  if (typeof MutationObserver === 'function') {
    const observer = new MutationObserver(() => {
      if (!document.body.classList.contains('sleeping')) return;
      if (state.visible || state.speaking) hide();
    });
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  const api = {
    show,
    hide,
    hitTest,
    getState,
    getLayout,
    isSpeaking,
    isVisible,
    setDisplayName,
    configure,
  };

  window.lumiBubble = api;
  // 便于 preview 调试时直接在控制台/调试面板里试带按钮气泡。
  window.lumiBubble.showLine = show;
})();