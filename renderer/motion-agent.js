'use strict';
// Geometry stays local. No text, captured image, model output or audio is interpolated into SVG.
(function (host) {
  const shapes = {
    idle: '<path opacity=".5" d="M5 12a7 7 0 0 1 14 0"/><rect x="3" y="8" width="18" height="13" rx="6"/><path stroke-width="2.6" d="M9 13v3m6-3v3"/><circle cx="12" cy="4.5" r="1.4" fill="currentColor"/>',
    listening: '<path class="ma-wave" d="M3 10v4"/><path class="ma-wave" d="M7.5 6v12"/><path class="ma-wave" d="M12 3v18"/><path class="ma-wave" d="M16.5 7v10"/><path class="ma-wave" d="M21 10v4"/>',
    thinking: '<circle class="ma-thought" cx="4.5" cy="12" r="2.2"/><circle class="ma-thought" cx="12" cy="12" r="2.2"/><circle class="ma-thought" cx="19.5" cy="12" r="2.2"/>',
    searching: '<circle opacity=".42" cx="12" cy="12" r="9.5"/><circle opacity=".45" cx="12" cy="12" r="5"/><g class="ma-rotor"><path d="M12 12l6.72-6.72A9.5 9.5 0 0 0 12 2.5" /><path fill="currentColor" opacity=".25" stroke="none" d="M12 12 18.72 5.28A9.5 9.5 0 0 0 5.28 5.28Z"/></g><circle class="ma-blip" fill="currentColor" cx="16" cy="8" r="1.4"/>',
    scanning: '<path d="M3 8V5q0-2 2-2h3m8 0h3q2 0 2 2v3M3 16v3q0 2 2 2h3m8 0h3q2 0 2-2v-3"/><path opacity=".55" d="M8 8h8M8 16h5"/><path class="ma-scan" d="M3 12h18"/>',
    executing: '<circle cx="12" cy="12" r="9.3" stroke-width="2.4" opacity=".25"/><circle class="ma-meter" cx="12" cy="12" r="9.3" stroke-width="2.4" pathLength="100" stroke-dasharray="0 100" transform="rotate(-90 12 12)"/><path class="ma-dial" d="M12 7.4a4.6 4.6 0 0 1 4.6 4.6M12 16.6A4.6 4.6 0 0 1 7.4 12"/>',
    success: '<circle class="ma-crown" cx="12" cy="12" r="9.5" opacity=".55"/><path class="ma-tick" pathLength="1" stroke-width="2.4" d="m7.5 12.5 3 3 6.5-7"/>',
    failed: '<path class="ma-crown" d="M12 2.5A9.5 9.5 0 1 1 3.8 7M2.5 3.5h4v4"/><path stroke-width="2.3" d="M12 7.5v5m0 3.6v.2"/>'
  };
  const names = Object.keys(shapes);
  function icon(kind) {
    const safe = names.includes(kind) ? kind : 'idle';
    return '<svg class="ma-icon ma-' + safe + '" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + shapes[safe] + '</svg>';
  }
  const emblem = `<svg xmlns="http://www.w3.org/2000/svg" class="ma-emblem" viewBox="0 0 132 132" fill="none" aria-hidden="true">
    <g class="ma-record" stroke="#62e5e8" stroke-width="1.4" stroke-linecap="round">
      <circle cx="66" cy="66" r="61" opacity=".15"/><path d="M11 40A61 61 0 0 1 43 9 M121 92A61 61 0 0 1 89 123"/>
      <circle opacity=".42" cx="66" cy="66" r="55" stroke-dasharray="1 7.64"/>
    </g>
    <g class="ma-shell">
      <path d="M28 65a38 38 0 0 1 76 0" stroke="#53747e" stroke-width="6" stroke-linecap="round"/>
      <path d="M66 26v21" stroke="#9abcc9" stroke-width="3.8"/>
      <circle class="ma-led" cx="66" cy="26" r="4.5" stroke="#d9fcff" stroke-width="1.4" fill="#52e5eb"/>
      <rect x="17" y="59" width="98" height="24" rx="8" fill="#1b5364" stroke="#75b3c9" stroke-width="1.5"/>
      <path d="M22 66v10m88-10v10" stroke="#8ffff9" stroke-width="3" stroke-linecap="round"/>
      <rect x="27" y="40" width="78" height="60" rx="23" fill="#d0e1ed"/>
      <path d="M31 66Q31 44 52 44H80Q100 44 101 66" fill="#f6fdff"/>
      <rect x="33" y="48" width="66" height="43" rx="17" fill="#09212e"/>
      <path d="M40 59Q48 47 89 53" stroke="#2a4d5d" stroke-width="2" stroke-linecap="round"/>
      <g class="ma-eyes" fill="#81fff6">
        <rect x="48" y="59" width="9" height="22" rx="4.5"/><rect x="75" y="59" width="9" height="22" rx="4.5"/>
        <path d="M51 63v11m27-11v11" stroke="white" stroke-width="2.5" stroke-linecap="round"/>
      </g>
    </g>
    <path class="ma-glint" d="M104 20q0 9-8 9 8 0 8 9 0-9 8-9-8 0-8-9" fill="#ffdc95"/>
  </svg>`;
  // A phase ending only releases the indicator. Only verified receipts earn a tick.
  function outcome(result, executing = false) {
    if (result?.aborted) return 'idle';
    if (!result?.ok) return 'failed';
    const plan = result.plan;
    if (plan && (!executing || ['cancelled','awaiting-confirmation','expired'].includes(plan.state))) return 'idle';
    const items = plan ? plan.receipts : result.actionReceipts;
    if (!Array.isArray(items) || items.length === 0) return 'idle';
    if (items.some(r => ['failed','blocked'].includes(r?.status))) return 'failed';
    if (plan && (plan.state !== 'completed' || plan.steps?.length !== items.length)) return 'idle';
    return items.every(r => r?.status === 'completed') ? 'success' : 'idle';
  }
  function completedFraction(progress) {
    const {step, total} = progress || {};
    return Number.isInteger(step) && Number.isInteger(total) && step > 0 && step <= total && total <= 6
      ? (step - 1) / total : 0;
  }
  function effective(phase, voice, scanning) {
    if (voice === 'recording') return 'listening';
    if (voice === 'transcribing') return 'thinking';
    if (scanning) return 'scanning';
    return names.includes(phase) ? phase : 'idle';
  }
  const api = { names, icon, emblem, outcome, completedFraction, effective };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  const el = id => document.getElementById(id);
  const reduced = host.matchMedia('(prefers-reduced-motion: reduce)');
  let phase = 'idle', voice = 'idle', scanning = false, progress, timer, intro, introTimer;
  function paint() {
    const kind = effective(phase, voice, scanning);
    const slot = el('agentSignal');
    if (slot && slot.dataset.state !== kind) {
      slot.dataset.state = kind;
      slot.innerHTML = icon(kind);
    }
    if (kind === 'executing') {
      slot?.querySelector('.ma-meter')?.setAttribute('stroke-dasharray', completedFraction(progress)*100 + ' 100');
    }
    document.documentElement.classList.toggle('ma-suspended', document.hidden);
  }
  function showPhase(next, amount) {
    clearTimeout(timer);
    progress = amount;
    phase = names.includes(next) ? next : 'idle';
    if (phase === 'success' || phase === 'failed') {
      if (document.hidden || el('companionCard')?.hidden) phase = 'idle';
      else timer = setTimeout(() => showPhase('idle'), 1650);
    }
    paint();
  }
  function voiceState(next) {
    voice = next;
    const btn = el('companionVoice');
    btn?.querySelector('.ma-icon')?.remove();
    if (btn && ['recording','transcribing'].includes(next)) {
      btn.insertAdjacentHTML('afterbegin', icon(next === 'recording' ? 'listening' : 'thinking'));
    }
    paint();
  }
  function scan(active) {
    scanning = !!active;
    el('agentEyesOcr')?.querySelector('.ma-icon')?.remove();
    if (scanning) el('agentEyesOcr')?.insertAdjacentHTML('afterbegin', icon('scanning'));
    paint();
  }
  function dismiss() {
    clearTimeout(introTimer);
    intro?.remove(); intro = null;
    for (const type of ['keydown','pointerdown','wheel']) document.removeEventListener(type, dismiss, true);
  }
  function start() {
    dismiss();
    if (reduced.matches || document.hidden) return;
    intro = document.createElement('div');
    intro.className = 'ma-intro';
    intro.setAttribute('aria-hidden','true');
    intro.innerHTML = '<div class="ma-logo">' + emblem + '<strong>Lumi<span> Music</span></strong></div>';
    document.body.append(intro);
    for (const type of ['keydown','pointerdown','wheel']) document.addEventListener(type, dismiss, {capture:true,passive:true});
    introTimer = setTimeout(dismiss, 1510);
  }
  if (el('lumiMark')) el('lumiMark').innerHTML = icon('idle');
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      dismiss();
      if (['success','failed'].includes(phase)) showPhase('idle');
    }
    paint();
  });
  reduced.addEventListener('change', () => { if (reduced.matches) dismiss(); });
  host.LumiAgentMotion = Object.freeze({...api, phase:showPhase, voice:voiceState, scan, start, dismiss});
  paint();
})(globalThis);
