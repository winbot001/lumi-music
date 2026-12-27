'use strict';

// The player and detached lyrics window use the same one-shot cue. No time
// interpolation is inferred from a lyric line, and no audio is read here.
(function mount(win, doc) {
  const motion = win.matchMedia('(prefers-reduced-motion: reduce)');
  const capsule = doc.getElementById('btnFocusCapsule');
  const settings = doc.querySelector('#settingsFocusGroup .focus-card-actions');
  const icon = capsule?.querySelector('.focus-capsule-icon');
  const slots = new Map();
  let lastPhase = 'idle';

  // Keep the original timer glyph for idle. The editable paths live in art/focus.
  if (icon) {
    icon.insertAdjacentHTML('beforeend',
      '<svg class="lm-focus-dial" viewBox="0 0 32 32" aria-hidden="true">' +
        '<circle class="lm-dial-track" cx="16" cy="16" r="13.3"/>' +
        '<circle class="lm-dial-progress" cx="16" cy="16" r="13.3" transform="rotate(-90 16 16)" pathLength="100" stroke-dasharray="100 100"/>' +
        '<g class="lm-dial-flower">' +
          '<path d="M16 16C10 12 12 6.5 16 6.5S22 12 16 16ZM16 16C22 20 20 25.5 16 25.5S10 20 16 16Z"/>' +
          '<path opacity=".78" d="M16 16C20 10 25.5 12 25.5 16S20 22 16 16ZM16 16C12 22 6.5 20 6.5 16S12 10 16 16Z"/>' +
          '<circle cx="16" cy="16" r="1.4" fill="white"/>' +
        '</g>' +
        '<path class="lm-dial-pause" d="M13 11V21M19 11V21"/>' +
        '<path class="lm-dial-check" d="M9.7 16L14.2 20.5L22.3 11.8"/>' +
        '<path class="lm-dial-rays" d="M16 -1V-4M16 33V36M-1 16H-4M33 16H36M4 4L2 2M28 4L30 2M4 28L2 30M28 28L30 30"/>' +
      '</svg>');
  }
  const progress = icon?.querySelector('.lm-dial-progress');
  const rays = icon?.querySelector('.lm-dial-rays');
  const surfaces = [capsule, settings].filter(Boolean);

  function quiet() {
    return doc.hidden || motion.matches;
  }

  function focus(snapshot) {
    if (!capsule || !snapshot) return;
    const phase = snapshot.phase;
    if (!['idle', 'focusing', 'breaking', 'paused', 'completed'].includes(phase)) return;
    // For a normal session the timer enters breaking in the same tick as
    // complete. Restoring an expired timer or manually skipping to break is silent.
    const celebrate = lastPhase === 'focusing' && snapshot.event === 'complete' &&
      (phase === 'breaking' || phase === 'completed') && !quiet();
    const fraction = phase === 'completed' ? 1 : phase === 'idle' ? 0 :
      Number.isFinite(snapshot.progress) ? Math.min(1, Math.max(0, snapshot.progress)) : 0;
    if (phase !== lastPhase) {
      capsule.classList.remove('lm-focus-bloom');
      lastPhase = phase;
    }
    for (const surface of surfaces) {
      if (surface.dataset.lmTimer !== phase) surface.dataset.lmTimer = phase;
      surface.style.setProperty('--lm-elapsed', String(fraction));
    }
    progress?.setAttribute('stroke-dashoffset', (100 - fraction * 100).toFixed(3));
    if (celebrate) capsule.classList.add('lm-focus-bloom');
  }

  function finishBurst() {
    capsule?.classList.remove('lm-focus-bloom');
  }
  rays?.addEventListener('animationend', finishBurst);
  rays?.addEventListener('animationcancel', finishBurst);

  function stopCue(slot) {
    slot.trace?.remove();
    slot.trace = null;
    slot.lift?.cancel();
    slot.lift = null;
  }

  function line(box, node, track, index, playing) {
    if (!box) return;
    let slot = slots.get(box);
    if (!slot) {
      slot = {};
      slots.set(box, slot);
    }
    // A resize may rebuild the whole track, and lyrics:line/lyrics:changed
    // carry identical payloads. Neither is a second transition.
    const text = node?.textContent || '';
    const changed = slot.index !== index || slot.track !== track || slot.text !== text;
    const active = playing && !quiet() && text && index >= 0 &&
      !node.classList.contains('is-offscreen') &&
      (box.id !== 'immLyrics' || doc.body.classList.contains('immersive-open')) &&
      (box.id !== 'lyricsBox' || (!doc.body.classList.contains('immersive-open') &&
        (!doc.body.dataset.tab || doc.body.dataset.tab === 'now')));
    if (changed || !active) stopCue(slot);
    Object.assign(slot, { index, track, text });
    if (!changed || !active) return;
    const trace = doc.createElement('span');
    trace.className = 'lm-lyric-trace';
    trace.setAttribute('aria-hidden', 'true');
    trace.innerHTML = '<svg viewBox="0 0 76 6"><path d="M1 3Q33 1.4 64 3Q33 4.6 1 3Z"/><path d="M69 0Q69.4 2.6 73 3Q69.4 3.4 69 6Q68.6 3.4 65 3Q68.6 2.6 69 0Z"/></svg>';
    slot.trace = trace;
    const dispose = () => {
      if (slot.trace === trace) stopCue(slot);
    };
    trace.addEventListener('animationend', dispose);
    trace.addEventListener('animationcancel', dispose);
    node.appendChild(trace);
    // Main and immersive already animate their entire lyric track. Only
    // the detached two-line display needs an additional short entrance.
    if (node.id === 'lyricsCurrent') {
      slot.lift = node.animate?.([
        { transform: 'translateY(4px)', opacity: 0.72 },
        { transform: 'translateY(0)', opacity: 1 },
      ], { duration: 270, easing: 'cubic-bezier(.23,.75,.27,1)' });
    }
  }

  function stopLines() {
    for (const slot of slots.values()) stopCue(slot);
  }

  function syncVisibility() {
    doc.body.classList.toggle('lm-motion-quiet', quiet());
    if (quiet()) {
      finishBurst();
      stopLines();
    }
  }
  doc.addEventListener('visibilitychange', syncVisibility);
  motion.addEventListener('change', syncVisibility);
  syncVisibility();

  // app.js is a preceding classic script. No extra IPC subscription or clock.
  if (typeof audio !== 'undefined') {
    for (const event of ['pause', 'ended', 'emptied', 'error']) audio.addEventListener(event, stopLines);
  }
  if (typeof state !== 'undefined' && state.focus) focus(state.focus);
  win.LumiFocusLyrics = Object.freeze({ focus, line });
})(window, document);
