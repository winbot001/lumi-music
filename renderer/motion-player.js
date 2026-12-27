'use strict';

// All effects are disposable. The original SVG, ARIA attributes and playback state
// stay owned by app.js, including during a preview or a cancelled transition.
(function () {
  const art = {
    // The halves share the same command order for SVG path interpolation.
    play: [
      'M8.25 5.4 Q8.25 3.9 9.77 4.55 L12.7 6.69 Q12.7 6.69 12.7 6.69 L12.7 17.31 Q12.7 17.31 12.7 17.31 L9.77 19.45 Q8.25 20.1 8.25 18.6 Z',
      'M12.3 6.40 Q12.3 6.40 12.3 6.40 L18.82 11.15 Q19.38 11.56 19.38 12 L19.38 12 Q19.38 12.44 18.82 12.85 L12.3 17.6 Q12.3 17.6 12.3 17.6 Z'
    ],
    pause: [
      'M6.5 6.85 Q6.5 5 8.35 5 L8.35 5 Q10.2 5 10.2 6.85 L10.2 17.15 Q10.2 19 8.35 19 L8.35 19 Q6.5 19 6.5 17.15 Z',
      'M13.8 6.85 Q13.8 5 15.65 5 L15.65 5 Q17.5 5 17.5 6.85 L17.5 17.15 Q17.5 19 15.65 19 L15.65 19 Q13.8 19 13.8 17.15 Z'
    ],
    note: 'M-3 2.2 V-8.3 Q-3 -9 -2.3 -9.2 L7 -11 Q8 -11.2 8 -10.2 V1.6 C8 6.2 0 7.6 0 3.4 C0 1.1 3.2 -.3 5.8 .4 V-6.8 L-.8 -5.5 V3.7 C-.8 8.6 -9 9.8 -9 5.7 C-9 3.3 -5.5 1.8 -3 2.2 Z',
    star: 'M0 -5 Q.5 -.7 4.5 0 Q.5 .6 0 5 Q-.5 .6 -4.5 0 Q-.5 -.7 0 -5 Z',
    cover: [
      'M-12 220 C50 267 92 261 159 220 S259 167 315 189',
      'M-14 233 C58 267 97 257 159 224 S258 167 318 181'
    ],
    vinyl: ['M26.2 201.3 A134 134 0 1 1 282 126.7', 'M35.94 208.11 A128 128 0 1 1 278 150'],
    bars: ['M3 9V15', 'M9 4V20', 'M15 7V17', 'M21 10V14'],
    ring: 'M12 1 A11 11 0 0 1 23 12 M12 23 A11 11 0 0 1 3 12'
  };

  // A new run cancels only its own channel. A late completion from a replaced
  // run must never clean up an element installed by its successor.
  function createRuns() {
    const active = new Map();
    function stop(key) {
      if (key === undefined) {
        for (const k of active.keys()) stop(k);
        return;
      }
      const run = active.get(key);
      if (!run) return;
      active.delete(key);
      for (const animation of run.animations) animation.cancel();
      for (const layer of run.layers) layer.remove();
    }
    function start(key, build) {
      stop(key);
      const run = { layers: [], animations: [] };
      active.set(key, run);
      const finish = () => { if (active.get(key) === run) stop(key); };
      try {
        build({
          add(host, layer) {
            run.layers.push(layer);
            host.appendChild(layer);
            return layer;
          },
          animate(el, frames, options) {
            run.animations.push(el.animate(frames, { fill: 'both', ...options }));
          }
        });
        if (!run.animations.length) finish();
        else Promise.allSettled(run.animations.map(a => a.finished)).then(finish);
      } catch (error) {
        finish();
        throw error;
      }
      return run.animations.length > 0;
    }
    return { start, stop };
  }

  function searchBusy(list, hint) {
    // The public-link search does not render skeletons or set aria-busy.
    return list?.getAttribute('aria-busy') === 'true' ||
      hint?.textContent.trim() === '正在检索公开音乐来源…';
  }

  function install(win) {
    const doc = win.document;
    const find = selector => doc.querySelector(selector);
    const get = id => doc.getElementById(id);
    const reduce = win.matchMedia('(prefers-reduced-motion: reduce)');
    const runs = createRuns();
    const spring = 'cubic-bezier(.23,.85,.26,1)';
    const allow = () => !doc.hidden && !reduce.matches && !!win.Element.prototype.animate;
    const visible = el => !!el && el.isConnected &&
      (el.checkVisibility ? el.checkVisibility({ visibilityProperty: true }) : !!el.getClientRects().length);
    const immersive = () => get('immersiveOverlay')?.classList.contains('open');
    const transport = name => get((immersive() ? 'imm' : 'btn') + name);

    function svg(tag, attrs) {
      const el = doc.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
      return el;
    }
    function layer(run, host, name, size = 24) {
      return run.add(host, svg('svg', { class: 'lmp-' + name, viewBox: '0 0 ' + size + ' ' + size,
        'aria-hidden': 'true', focusable: 'false' }));
    }
    function path(parent, d, attrs = {}) {
      return parent.appendChild(svg('path', { d, ...attrs }));
    }

    function morph(playing, preview) {
      const btn = transport('Play');
      if (!visible(btn)) return false;
      return runs.start('play', run => {
        const icon = layer(run, btn, 'morph');
        const from = playing ? art.play : art.pause;
        const to = playing ? art.pause : art.play;
        from.forEach((d, i) => {
          run.animate(path(icon, to[i]), [
            { d: 'path("' + d + '")' }, { d: 'path("' + to[i] + '")' }
          ], { duration: 236, easing: spring, endDelay: preview ? 380 : 0 });
        });
        run.animate(icon, [{ transform: 'scale(1)' }, { transform: 'scale(.84)', offset: .26 },
          { transform: 'scale(1.08)', offset: .76 }, { transform: 'scale(1)' }],
        { duration: 270, easing: 'ease-out' });
      });
    }

    function skip(next) {
      const icon = transport(next ? 'Next' : 'Prev')?.querySelector('svg');
      if (!visible(icon)) return false;
      const dx = next ? 7 : -7;
      return runs.start('skip', run => run.animate(icon, [
        { transform: 'translateX(0)', opacity: 1 },
        { transform: 'translateX(' + dx + 'px)', opacity: 0, offset: .36 },
        { transform: 'translateX(' + -dx + 'px)', opacity: 0, offset: .37 },
        { transform: 'translateX(' + dx * .16 + 'px)', opacity: 1, offset: .78 },
        { transform: 'translateX(0)', opacity: 1 }
      ], { duration: 285, easing: 'ease-in-out' }));
    }

    function heart(btn, liked) {
      const icon = btn?.querySelector('svg');
      if (!visible(icon)) return false;
      return runs.start(btn, run => {
        run.animate(icon, [
          { transform: 'scale(1)' }, { transform: 'scale(.72)', offset: .22 },
          { transform: liked ? 'scale(1.32)' : 'scale(1.06)', offset: .55 },
          { transform: 'scale(1)' }
        ], { duration: liked ? 375 : 245, easing: 'ease-out' });
        if (!liked) return;
        const burst = layer(run, btn, 'burst', 48);
        for (let i = 0; i < 7; i++) {
          const angle = i * Math.PI * 2 / 7 - 1.36;
          const at = (r, scale) => 'translate(' + (24 + r * Math.cos(angle)) + 'px,' +
            (24 + r * Math.sin(angle)) + 'px) scale(' + scale + ')';
          run.animate(path(burst, art.star), [
            { transform: at(8, .1), opacity: 0 },
            { transform: at(14, i % 2 ? .78 : .48), opacity: 1, offset: .34 },
            { transform: at(i % 2 ? 23 : 19, .08), opacity: 0 }
          ], { delay: 55 + i * 6, duration: 415, easing: 'ease-out' });
        }
      });
    }

    function trail(run, host, vinyl) {
      const overlay = layer(run, host, 'trail', 300);
      const lines = vinyl ? art.vinyl : art.cover;
      lines.forEach((d, index) => {
        const line = path(overlay, d, { pathLength: 100, class: 'lmp-trace' });
        run.animate(line, [
          { strokeDashoffset: '28', opacity: 0 },
          { strokeDashoffset: '7', opacity: index ? .44 : .92, offset: .18 },
          { strokeDashoffset: '-62', opacity: index ? .3 : .8, offset: .74 },
          { strokeDashoffset: '-100', opacity: 0 }
        ], { duration: 940, delay: index * 66, easing: 'ease-in-out' });
      });
      // Sample the actual designed curve, in SVG user units. No per-frame JS.
      const rail = overlay.firstElementChild;
      const length = rail.getTotalLength();
      const keys = Array.from({ length: 17 }, (_, i) => {
        const t = i / 16;
        const p = rail.getPointAtLength(length * (.08 + .81 * t));
        const x = vinyl ? p.x : p.x - 3;
        const y = vinyl ? p.y : p.y - 14;
        return { transform: 'translate(' + x + 'px,' + y + 'px) rotate(' + (20 * t - 8) + 'deg)',
          opacity: Math.min(1, t * 5, (1 - t) * 5) };
      });
      run.animate(path(overlay, art.note, { class: 'lmp-note' }), keys,
        { duration: 852, delay: 64, easing: 'ease-in-out' });
      for (const [index, t] of [.24, .49, .76].entries()) {
        const p = rail.getPointAtLength(length * t);
        const at = 'translate(' + p.x + 'px,' + p.y + 'px) ';
        run.animate(path(overlay, art.star), [
          { transform: at + 'scale(.15)', opacity: 0 },
          { transform: at + 'scale(1.28)', opacity: .98, offset: .33 },
          { transform: at + 'scale(.05)', opacity: 0 }
        ], { duration: 330, delay: 218 + index * 166, easing: 'ease-out' });
      }
    }

    function track() {
      const stage = immersive() ? get('immCoverCard') :
        visible(get('artFrame')) ? get('artFrame') : get('art3dCard');
      const dock = find('.dock-art');
      return runs.start('track', run => {
        if (visible(stage)) trail(run, stage, stage.id === 'artFrame');
        if (!immersive() && visible(dock)) {
          const streak = doc.createElement('span');
          streak.className = 'lmp-sheen';
          streak.setAttribute('aria-hidden', 'true');
          run.animate(run.add(dock, streak), [
            { transform: 'translateX(-100%)' }, { transform: 'translateX(100%)' }
          ], { duration: 568, easing: 'ease-in-out' });
        }
      });
    }

    function indicator(kind, busy, preview = false) {
      runs.stop(kind);
      if (!busy || !allow()) return false;
      const search = kind === 'search';
      const host = search ? get('onlineSearch')?.closest('.field') : transport('Play');
      if (!visible(host) || (search && immersive())) return false;
      return runs.start(kind, run => {
        const icon = layer(run, host, kind);
        const options = { duration: 920, iterations: preview ? 2 : Infinity, easing: 'ease-in-out' };
        if (search) {
          art.bars.forEach((d, i) => run.animate(path(icon, d), [
            { transform: 'scaleY(.34)' }, { transform: 'scaleY(1)', offset: .38 },
            { transform: 'scaleY(.34)' }
          ], { ...options, delay: i * 105 }));
        } else {
          const ring = path(icon, art.ring);
          run.animate(ring, [{ transform: 'rotate(0deg)', opacity: 1 }, { transform: 'rotate(360deg)', opacity: 1 }],
            { ...options, delay: preview ? 0 : 160, fill: 'none', easing: 'linear' });
        }
      });
    }

    const play = get('btnPlay');
    const like = get('btnLike');
    const meta = find('.stage-track-meta');
    const hint = get('onlineHint');
    const list = get('onlineList');
    const isPlaying = () => play?.querySelector('use')?.getAttribute('href') === '#i-pause';
    const isLiked = () => like?.getAttribute('aria-pressed') === 'true';
    let playing = isPlaying(), liked = isLiked();
    function syncIndicators() {
      indicator('search', searchBusy(list, hint));
      indicator('loading', play?.getAttribute('aria-busy') === 'true');
    }
    function refresh() {
      runs.stop();
      if (allow()) syncIndicators();
    }
    const observer = new win.MutationObserver(records => {
      const changed = el => records.some(r => r.target === el);
      const swapped = changed(meta) && meta.classList.contains('swapping');
      const nowPlaying = isPlaying(), nowLiked = isLiked();
      if (allow()) {
        if (swapped || like?.disabled) {
          runs.stop(like);
          runs.stop('track');
          if (swapped && !like?.disabled) track();
        } else if (liked !== nowLiked && !immersive()) heart(like, nowLiked);
        if (playing !== nowPlaying) morph(nowPlaying, false);
        if (changed(play)) indicator('loading', play.getAttribute('aria-busy') === 'true');
        if (changed(list) || changed(hint)) indicator('search', searchBusy(list, hint));
      }
      playing = nowPlaying;
      liked = nowLiked;
    });
    const watch = (node, options) => { if (node) observer.observe(node, options); };
    watch(meta, { attributeFilter: ['class'] });
    watch(like, { attributeFilter: ['aria-pressed', 'disabled'] });
    watch(play, { attributeFilter: ['aria-label', 'aria-busy'] });
    watch(list, { attributeFilter: ['aria-busy'] });
    watch(hint, { childList: true });
    // Playing toggles the vinyl class too. Only actual layout changes cancel
    // a track reveal, never a playback event for that same track.
    const layout = new win.MutationObserver(records => {
      if (records.some(({ target, oldValue }) => {
        const before = (oldValue || '').split(/\s+/);
        return ['active', 'open', 'hidden'].some(c => before.includes(c) !== target.classList.contains(c));
      })) refresh();
    });
    for (const el of [get('immersiveOverlay'), get('vinylStage'), find('[data-view="online"]'), find('[data-view="now"]')]) {
      if (el) layout.observe(el, { attributeFilter: ['class'], attributeOldValue: true });
    }
    doc.addEventListener('click', event => {
      if (!allow()) return;
      const btn = event.target.closest?.('button');
      if (!btn || btn.disabled) return;
      if (btn.id === 'btnPrev' || btn.id === 'immPrev') skip(false);
      else if (btn.id === 'btnNext' || btn.id === 'immNext') skip(true);
      else if (btn.matches('.mini-btn') && btn.querySelector('use[href="#i-heart"]')) {
        heart(btn, !btn.classList.contains('liked'));
      }
    }, true);
    doc.addEventListener('visibilitychange', refresh);
    reduce.addEventListener('change', refresh);
    win.addEventListener('pagehide', () => runs.stop());
    syncIndicators();

    function demo(kind) {
      if (!allow()) return false;
      switch (kind) {
        case 'play': case 'pause': return morph(kind === 'play', true);
        case 'prev': case 'next': return skip(kind === 'next');
        case 'like': case 'unlike': return heart(like, kind === 'like');
        case 'track': return track();
        case 'loading': case 'search': return indicator(kind, true, true);
        default: return false;
      }
    }
    return Object.freeze({ demo, stop: refresh });
  }

  if (typeof module === 'object' && module.exports) module.exports = { createRuns, searchBusy, art, install };
  if (typeof window !== 'undefined' && window.document) window.LumiPlayerMotion = install(window);
})();
