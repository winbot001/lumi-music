'use strict';

/* ---------------------------------------------------------------
   Lumi · expressive motion layer

   The player controller owns interaction state. This module turns that
   state into short, non-repeating robot gestures, abstract visor moods and
   the small green screen-saver shown while Lumi is asleep.
----------------------------------------------------------------*/

(() => {
  const body = document.body;
  const petSvg = document.getElementById('petSvg');
  const head = document.getElementById('head');
  const neck = document.getElementById('neck');
  const armL = document.getElementById('armL');
  const armR = document.getElementById('armR');
  const forearmL = document.getElementById('forearmL');
  const forearmR = document.getElementById('forearmR');
  // 耳朵两侧灯带承担原先天线的情绪反馈；身体不再做出抬臂动作。
  const antenna = document.getElementById('antenna');
  const shoulderL = document.getElementById('shoulderL');
  const shoulderR = document.getElementById('shoulderR');
  const eyes = document.querySelector('.eyes');
  const eyeBars = [...document.querySelectorAll('.eye-bar')];
  const eyeCores = [...document.querySelectorAll('.eye-core')];
  const matrixColumns = [...document.querySelectorAll('[data-rain-column]')].map((col, idx) => ({
    el: col,
    cells: [...col.querySelectorAll('[data-matrix]')],
    head: (idx * 3) % 13,
    trailLen: 5 + (idx % 2),
    ticksPerStep: idx % 3 === 0 ? 2 : 1,
    tickCount: idx % 2,
  }));

  const MOODS = [
    'idle',
    'curious',
    'happy',
    'surprised',
    'focus',
    'listen',
    'thinking',
    'wink',
    'proud',
    'sleep',
  ];
  const reduceMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const animationTargets = new Map();
  const actionTimers = new Set();
  let idleTimer = 0;
  let matrixTimer = 0;
  let moodTimer = 0;
  let actionToken = 0;
  let busyUntil = 0;
  let mode = 'sleep';
  let paused = false;
  let snapLock = false;
  let tracking = false;
  let beatCount = 0;
  let lastBeatAccentAt = 0;
  let lastRaiseAt = 0;
  let lastRaiseSide = -1;

  const clock = () => performance.now();
  const random = (min, max) => min + Math.random() * (max - min);
  const choice = (items) => items[Math.floor(Math.random() * items.length)];

  function setMood(name, duration = 0) {
    window.clearTimeout(moodTimer);
    body.classList.remove(...MOODS.map((mood) => `mood-${mood}`));
    body.classList.add(`mood-${name}`);
    if (!duration || !Number.isFinite(duration)) return;
    moodTimer = window.setTimeout(() => {
      if (!paused && !document.hidden) setMood(defaultMood());
    }, duration);
  }

  function defaultMood() {
    if (mode === 'sleep') return 'sleep';
    if (mode === 'dance') return 'focus';
    if (mode === 'hover') return 'curious';
    return 'idle';
  }

  function animate(target, frames, duration = 500, easing = 'cubic-bezier(0.22, 0.8, 0.36, 1)') {
    // 手臂保持自然下垂。所有历史动作里的 armR/armL 挥动、举起都统一跳过。
    if (target === armL || target === armR || target === forearmL || target === forearmR) {
      return Promise.resolve();
    }
    if (!target || reduceMotion || paused || typeof target.animate !== 'function') {
      return Promise.resolve();
    }
    const previous = animationTargets.get(target);
    if (previous) {
      try {
        previous.cancel();
      } catch {
        /* animation already finished */
      }
    }
    const animation = target.animate(frames, {
      duration,
      easing,
      fill: 'both',
    });
    animationTargets.set(target, animation);
    return animation.finished
      .catch(() => {
        /* a newer gesture replaced this one */
      })
      .finally(() => {
        if (animationTargets.get(target) === animation) {
          animationTargets.delete(target);
          try {
            animation.cancel();
          } catch {
            /* ignore */
          }
        }
      });
  }

  function animateAll(targets, frames, duration = 500, easing = 'cubic-bezier(0.22, 0.8, 0.36, 1)') {
    return Promise.all(targets.map((target) => animate(target, frames, duration, easing)));
  }

  function cancelAnimations() {
    animationTargets.forEach((animation) => {
      try {
        animation.cancel();
      } catch {
        /* ignore */
      }
    });
    animationTargets.clear();
  }

  function clearActionTimers() {
    actionTimers.forEach((id) => window.clearTimeout(id));
    actionTimers.clear();
  }

  function cancelActions() {
    actionToken += 1;
    busyUntil = 0;
    clearActionTimers();
    cancelAnimations();
  }

  function afterAction(token, delay, callback) {
    const id = window.setTimeout(() => {
      actionTimers.delete(id);
      if (token !== actionToken || paused || document.hidden) return;
      callback();
    }, delay);
    actionTimers.add(id);
  }

  function moveIdle() {
    return !paused && !snapLock && !document.hidden && mode !== 'sleep';
  }

  function queueIdle(delay = random(2800, 5400)) {
    window.clearTimeout(idleTimer);
    idleTimer = 0;
    if (!moveIdle() || reduceMotion || tracking) return;
    idleTimer = window.setTimeout(() => {
      idleTimer = 0;
      if (!moveIdle() || tracking) return;
      if (clock() < busyUntil) {
        queueIdle(random(700, 1300));
        return;
      }
      const actions =
        mode === 'dance'
          ? [
              'danceLeft',
              'danceRight',
              'danceSpin',
              'tinyHop',
              'proudPuff',
              'doubleWave',
              'lookAround',
              'stretch',
              'cheer',
              'excitedShiver',
            ]
          : mode === 'hover'
            ? [
                'curiousPeek',
                'listenTilt',
                'surprisedLook',
                'doubleWave',
                'happyWave',
                'doubleTake',
                'ponder',
                'shrug',
                'quickNod',
                'antennaFlick',
              ]
            : [
                'lookAround',
                'doubleTake',
                'quickNod',
                'doubleNod',
                'thinkTap',
                'leanLeft',
                'leanRight',
                'shrug',
                'antennaFlick',
                'antennaSweep',
                'stretch',
                'happyPulse',
                'curiousPeek',
                'ponder',
                'winkFlash',
                'excitedShiver',
              ];
      perform(choice(actions));
      const wait = Math.max(2200, busyUntil - clock() + random(900, 2400));
      queueIdle(wait);
    }, delay);
  }

  function beginAction(duration) {
    if (!moveIdle() || reduceMotion) return null;
    if (clock() < busyUntil) return null;
    actionToken += 1;
    clearActionTimers();
    busyUntil = clock() + duration;
    return actionToken;
  }

  function finishMood(token, mood = defaultMood(), delay = 0) {
    afterAction(token, delay, () => {
      busyUntil = 0;
      setMood(mood);
    });
  }

  function perform(name) {
    const duration = {
      startup: 1250,
      sleepyStretch: 1350,
      doubleNod: 940,
      thinkTap: 1500,
      leanLeft: 1240,
      leanRight: 1240,
      lookAround: 1450,
      quickNod: 780,
      shrug: 1050,
      antennaFlick: 900,
      antennaSweep: 1040,
      stretch: 1350,
      happyPulse: 1250,
      curiousPeek: 1200,
      listenTilt: 1380,
      surprisedLook: 1080,
      happyWave: 1650,
      doubleWave: 1780,
      doubleTake: 1380,
      ponder: 1450,
      winkFlash: 760,
      excitedShiver: 1180,
      cheer: 1450,
      tinyHop: 980,
      proudPuff: 1460,
      danceLeft: 1050,
      danceRight: 1050,
      danceSpin: 1300,
    }[name];
    const token = beginAction(duration || 900);
    if (!token) return;

    if (name === 'startup') {
      setMood('surprised', 520);
      animate(head, [
        { transform: 'rotate(0deg) translate(0, 2px)' },
        { transform: 'rotate(1deg) translate(0, -3px)', offset: 0.35 },
        { transform: 'rotate(0deg) translate(0, 0)', offset: 0.72 },
        { transform: 'rotate(0deg) translate(0, 0)' },
      ], 720);
      animate(antenna, [
        { transform: 'rotate(0deg) scaleY(0.92)' },
        { transform: 'rotate(-12deg) scaleY(1)', offset: 0.28 },
        { transform: 'rotate(8deg)', offset: 0.58 },
        { transform: 'rotate(0deg)' },
      ], 760);
      afterAction(token, 210, () => {
        animate(armL, [
          { transform: 'translateY(2px) rotate(0deg)' },
          { transform: 'translateY(-1px) rotate(48deg)', offset: 0.48 },
          { transform: 'translateY(1px) rotate(8deg)', offset: 0.82 },
          { transform: 'translateY(0) rotate(0deg)' },
        ], 920);
        animate(armR, [
          { transform: 'translateY(2px) rotate(0deg)' },
          { transform: 'translateY(-1px) rotate(-48deg)', offset: 0.48 },
          { transform: 'translateY(1px) rotate(-8deg)', offset: 0.82 },
          { transform: 'translateY(0) rotate(0deg)' },
        ], 920);
      });
      finishMood(token, defaultMood(), 1120);
      return;
    }

    if (name === 'sleepyStretch') {
      setMood('sleep', duration);
      animate(head, [
        { transform: 'rotate(-22.2deg) translate(-6.6px, 15.2px)' },
        { transform: 'rotate(-23.8deg) translate(-7.5px, 16.8px)', offset: 0.44 },
        { transform: 'rotate(-21.4deg) translate(-6px, 13.8px)', offset: 0.72 },
        { transform: 'rotate(-23deg) translate(-7px, 16px)' },
      ], 1100, 'ease-in-out');
      animate(antenna, [
        { transform: 'translateY(1px) rotate(-3deg) scaleY(0.9)' },
        { transform: 'translateY(2px) rotate(-5deg) scaleY(0.88)', offset: 0.48 },
        { transform: 'translateY(1px) rotate(-3deg) scaleY(0.9)' },
      ], 1100, 'ease-in-out');
      finishMood(token, 'sleep', duration - 40);
      return;
    }

    if (name === 'doubleNod') {
      setMood('happy', 760);
      animate(head, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(2.5deg) translateY(4px)', offset: 0.2 },
        { transform: 'rotate(-1deg) translateY(-2px)', offset: 0.4 },
        { transform: 'rotate(2deg) translateY(3px)', offset: 0.6 },
        { transform: 'rotate(-0.5deg) translateY(-1px)', offset: 0.78 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 850);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-8deg)', offset: 0.22 },
        { transform: 'rotate(5deg)', offset: 0.42 },
        { transform: 'rotate(-6deg)', offset: 0.64 },
        { transform: 'rotate(0deg)' },
      ], 850);
      animateAll(eyeBars, [
        { transform: 'scaleY(1)' },
        { transform: 'scaleY(0.68) translateY(4px)', offset: 0.24 },
        { transform: 'scaleY(0.86) translateY(2px)', offset: 0.56 },
        { transform: 'scaleY(1) translateY(0)' },
      ], 820);
      finishMood(token, defaultMood(), 860);
      return;
    }

    if (name === 'thinkTap') {
      setMood('thinking', 1260);
      animate(head, [
        { transform: 'rotate(0deg) translate(0, 0)' },
        { transform: 'rotate(7deg) translate(1px, 1px)', offset: 0.28 },
        { transform: 'rotate(5.5deg) translate(1px, 2px)', offset: 0.72 },
        { transform: 'rotate(0deg) translate(0, 0)' },
      ], 1360, 'ease-in-out');
      animate(eyes, [
        { transform: 'translate(0, 0)' },
        { transform: 'translate(1.2px, -1px)', offset: 0.3 },
        { transform: 'translate(1.6px, -1px)', offset: 0.68 },
        { transform: 'translate(0, 0)' },
      ], 1360, 'ease-in-out');
      animate(armR, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(-34deg) translateY(-1px)', offset: 0.28 },
        { transform: 'rotate(-25deg) translateY(-1px)', offset: 0.42 },
        { transform: 'rotate(-35deg) translateY(-1px)', offset: 0.55 },
        { transform: 'rotate(-27deg) translateY(-1px)', offset: 0.68 },
        { transform: 'rotate(-33deg) translateY(-1px)', offset: 0.8 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 1340);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(9deg)', offset: 0.3 },
        { transform: 'rotate(6deg)', offset: 0.7 },
        { transform: 'rotate(0deg)' },
      ], 1280);
      finishMood(token, defaultMood(), 1360);
      return;
    }

    if (name === 'leanLeft' || name === 'leanRight') {
      const direction = name === 'leanLeft' ? -1 : 1;
      const mood = name === 'leanLeft' ? 'listen' : 'curious';
      setMood(mood, 1080);
      animate(head, [
        { transform: 'rotate(0deg) translate(0, 0)' },
        {
          transform: `rotate(${direction * 8}deg) translate(${direction * 2}px, 2px)`,
          offset: 0.34,
        },
        {
          transform: `rotate(${direction * 7}deg) translate(${direction * 2}px, 2px)`,
          offset: 0.7,
        },
        { transform: 'rotate(0deg) translate(0, 0)' },
      ], 1120, 'ease-in-out');
      animate(neck, [
        { transform: 'translate(0, 0) rotate(0deg) scaleY(1)' },
        { transform: `translate(${direction}px, 1px) rotate(${direction * 2}deg) scaleY(0.96)`, offset: 0.4 },
        { transform: 'translate(0, 0) rotate(0deg) scaleY(1)' },
      ], 1120, 'ease-in-out');
      animate(direction < 0 ? armL : armR, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: `rotate(${direction * 10}deg) translateY(1px)`, offset: 0.4 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 1040);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: `rotate(${direction * 12}deg)`, offset: 0.38 },
        { transform: `rotate(${direction * 8}deg)`, offset: 0.7 },
        { transform: 'rotate(0deg)' },
      ], 1060);
      finishMood(token, defaultMood(), 1120);
      return;
    }

    if (name === 'lookAround') {
      setMood('curious', 980);
      animate(head, [
        { transform: 'rotate(0deg) translate(0, 0)' },
        { transform: 'rotate(-7deg) translate(-1px, 0)', offset: 0.25 },
        { transform: 'rotate(-5deg) translate(-1px, 0)', offset: 0.48 },
        { transform: 'rotate(7deg) translate(1px, 0)', offset: 0.72 },
        { transform: 'rotate(0deg) translate(0, 0)' },
      ], 1360);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(9deg)', offset: 0.27 },
        { transform: 'rotate(-7deg)', offset: 0.72 },
        { transform: 'rotate(0deg)' },
      ], 1300);
      finishMood(token, defaultMood(), 1160);
      return;
    }

    if (name === 'quickNod') {
      setMood('happy', 620);
      animate(head, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(2deg) translateY(3px)', offset: 0.25 },
        { transform: 'rotate(-1deg) translateY(-2px)', offset: 0.55 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 700);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-6deg)', offset: 0.35 },
        { transform: 'rotate(3deg)', offset: 0.72 },
        { transform: 'rotate(0deg)' },
      ], 690);
      finishMood(token, defaultMood(), 700);
      return;
    }

    if (name === 'shrug') {
      setMood('surprised', 760);
      animate(armL, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(22deg) translateY(-2px)', offset: 0.34 },
        { transform: 'rotate(17deg) translateY(-2px)', offset: 0.62 },
        { transform: 'rotate(0deg)' },
      ], 900);
      animate(armR, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-22deg) translateY(-2px)', offset: 0.34 },
        { transform: 'rotate(-17deg) translateY(-2px)', offset: 0.62 },
        { transform: 'rotate(0deg)' },
      ], 900);
      animate(head, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(-2deg) translateY(-1px)', offset: 0.4 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 900);
      finishMood(token, defaultMood(), 900);
      return;
    }

    if (name === 'antennaFlick') {
      setMood('curious', 760);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(18deg)', offset: 0.16 },
        { transform: 'rotate(-11deg)', offset: 0.34 },
        { transform: 'rotate(7deg)', offset: 0.51 },
        { transform: 'rotate(-4deg)', offset: 0.7 },
        { transform: 'rotate(0deg)' },
      ], 780, 'ease-out');
      animate(head, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(2deg) translateY(-1px)', offset: 0.35 },
        { transform: 'rotate(0deg)' },
      ], 700);
      finishMood(token, defaultMood(), 720);
      return;
    }

    if (name === 'antennaSweep') {
      setMood('happy', 920);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(20deg)', offset: 0.15 },
        { transform: 'rotate(-16deg)', offset: 0.31 },
        { transform: 'rotate(12deg)', offset: 0.47 },
        { transform: 'rotate(-9deg)', offset: 0.63 },
        { transform: 'rotate(5deg)', offset: 0.78 },
        { transform: 'rotate(0deg)' },
      ], 960, 'ease-in-out');
      animate(head, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-2deg)', offset: 0.28 },
        { transform: 'rotate(2deg)', offset: 0.6 },
        { transform: 'rotate(0deg)' },
      ], 900);
      animateAll(eyeBars, [
        { transform: 'scaleY(1)' },
        { transform: 'scaleY(1.08)', offset: 0.24 },
        { transform: 'scaleY(0.9)', offset: 0.62 },
        { transform: 'scaleY(1)' },
      ], 880);
      finishMood(token, defaultMood(), 930);
      return;
    }

    if (name === 'stretch') {
      setMood('happy', 950);
      animate(head, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(2deg) translateY(-3px)', offset: 0.4 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 950);
      animate(neck, [
        { transform: 'translateY(0) scaleY(1)' },
        { transform: 'translateY(-2px) scaleY(1.03)', offset: 0.4 },
        { transform: 'translateY(0) scaleY(1)' },
      ], 950);
      animate(armL, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(54deg) translateY(-1px)', offset: 0.42 },
        { transform: 'rotate(46deg) translateY(-1px)', offset: 0.68 },
        { transform: 'rotate(0deg)' },
      ], 1120);
      animate(armR, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-54deg) translateY(-1px)', offset: 0.42 },
        { transform: 'rotate(-46deg) translateY(-1px)', offset: 0.68 },
        { transform: 'rotate(0deg)' },
      ], 1120);
      finishMood(token, defaultMood(), 1120);
      return;
    }

    if (name === 'happyPulse') {
      setMood('happy', 1200);
      animateAll(eyeBars, [
        { transform: 'scaleY(1)' },
        { transform: 'scaleY(0.68) translateY(4px)', offset: 0.32 },
        { transform: 'scaleY(0.74) translateY(3px)', offset: 0.68 },
        { transform: 'scaleY(1) translateY(0)' },
      ], 920);
      animate(armL, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(13deg)', offset: 0.38 },
        { transform: 'rotate(0deg)' },
      ], 850);
      animate(armR, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-13deg)', offset: 0.38 },
        { transform: 'rotate(0deg)' },
      ], 850);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-7deg)', offset: 0.35 },
        { transform: 'rotate(5deg)', offset: 0.6 },
        { transform: 'rotate(0deg)' },
      ], 920);
      finishMood(token, defaultMood(), 950);
      return;
    }

    if (name === 'curiousPeek') {
      setMood('curious', 1080);
      animate(head, [
        { transform: 'rotate(0deg) translate(0, 0)' },
        { transform: 'rotate(-8deg) translate(-1px, 2px)', offset: 0.38 },
        { transform: 'rotate(-6deg) translate(-1px, 2px)', offset: 0.68 },
        { transform: 'rotate(0deg) translate(0, 0)' },
      ], 1080);
      animateAll(eyeBars, [
        { transform: 'scaleY(1)' },
        { transform: 'scaleY(0.76) translateY(2px)', offset: 0.38 },
        { transform: 'scaleY(1.06) translateY(-1px)', offset: 0.7 },
        { transform: 'scaleY(1)' },
      ], 1080);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(13deg)', offset: 0.28 },
        { transform: 'rotate(10deg)', offset: 0.66 },
        { transform: 'rotate(0deg)' },
      ], 1040);
      animate(eyes, [
        { transform: 'translate(0, 0)' },
        { transform: 'translate(-1.2px, 0.3px)', offset: 0.37 },
        { transform: 'translate(1px, 0)', offset: 0.72 },
        { transform: 'translate(0, 0)' },
      ], 1080);
      finishMood(token, defaultMood(), 1060);
      return;
    }

    if (name === 'listenTilt') {
      setMood('listen', 1200);
      animate(head, [
        { transform: 'rotate(0deg) translate(0, 0)' },
        { transform: 'rotate(-9deg) translate(-2px, 2px)', offset: 0.28 },
        { transform: 'rotate(-7deg) translate(-1px, 3px)', offset: 0.72 },
        { transform: 'rotate(0deg) translate(0, 0)' },
      ], 1280, 'ease-in-out');
      animate(eyes, [
        { transform: 'translate(0, 0)' },
        { transform: 'translate(-1.4px, -0.5px)', offset: 0.3 },
        { transform: 'translate(-1px, 0)', offset: 0.7 },
        { transform: 'translate(0, 0)' },
      ], 1260);
      animate(armL, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(14deg) translateY(-1px)', offset: 0.35 },
        { transform: 'rotate(8deg) translateY(0)', offset: 0.68 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 1160);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(15deg)', offset: 0.3 },
        { transform: 'rotate(10deg)', offset: 0.66 },
        { transform: 'rotate(0deg)' },
      ], 1200);
      finishMood(token, defaultMood(), 1260);
      return;
    }

    if (name === 'surprisedLook') {
      setMood('surprised', 900);
      animate(head, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(4deg) translateY(-4px)', offset: 0.2 },
        { transform: 'rotate(1deg) translateY(-3px)', offset: 0.38 },
        { transform: 'rotate(-3deg) translateY(-1px)', offset: 0.68 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 980, 'cubic-bezier(0.2, 0.9, 0.3, 1)');
      animate(eyes, [
        { transform: 'translate(0, 0)' },
        { transform: 'translate(2.2px, -1px)', offset: 0.18 },
        { transform: 'translate(-1.8px, 0)', offset: 0.56 },
        { transform: 'translate(0, 0)' },
      ], 980);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-20deg) scaleY(1.08)', offset: 0.2 },
        { transform: 'rotate(14deg)', offset: 0.44 },
        { transform: 'rotate(-6deg)', offset: 0.66 },
        { transform: 'rotate(0deg)' },
      ], 960);
      animate(armL, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(19deg) translateY(-2px)', offset: 0.28 },
        { transform: 'rotate(12deg) translateY(-1px)', offset: 0.6 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 880);
      animate(armR, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(-19deg) translateY(-2px)', offset: 0.28 },
        { transform: 'rotate(-12deg) translateY(-1px)', offset: 0.6 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 880);
      finishMood(token, defaultMood(), 960);
      return;
    }

    if (name === 'happyWave') {
      setMood('happy', 1360);
      animate(head, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(4deg) translateY(-1px)', offset: 0.28 },
        { transform: 'rotate(5deg) translateY(-1px)', offset: 0.72 },
        { transform: 'rotate(0deg)' },
      ], 1180);
      animate(armR, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-58deg)', offset: 0.2 },
        { transform: 'rotate(-35deg)', offset: 0.37 },
        { transform: 'rotate(-59deg)', offset: 0.53 },
        { transform: 'rotate(-35deg)', offset: 0.7 },
        { transform: 'rotate(-54deg)', offset: 0.84 },
        { transform: 'rotate(0deg)' },
      ], 1380);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-9deg)', offset: 0.28 },
        { transform: 'rotate(7deg)', offset: 0.5 },
        { transform: 'rotate(-4deg)', offset: 0.72 },
        { transform: 'rotate(0deg)' },
      ], 1300);
      animateAll(eyeBars, [
        { transform: 'scaleY(1)' },
        { transform: 'scaleY(0.72) translateY(3px)', offset: 0.24 },
        { transform: 'scaleY(0.78) translateY(2px)', offset: 0.72 },
        { transform: 'scaleY(1) translateY(0)' },
      ], 1240);
      finishMood(token, defaultMood(), 1350);
      return;
    }

    if (name === 'doubleWave') {
      setMood('happy', 1450);
      animate(head, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(-3deg) translateY(-2px)', offset: 0.25 },
        { transform: 'rotate(3deg) translateY(-2px)', offset: 0.52 },
        { transform: 'rotate(-2deg) translateY(-1px)', offset: 0.76 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 1420);
      animate(armL, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(62deg) translateY(-2px)', offset: 0.18 },
        { transform: 'rotate(39deg) translateY(-1px)', offset: 0.34 },
        { transform: 'rotate(65deg) translateY(-2px)', offset: 0.5 },
        { transform: 'rotate(42deg) translateY(-1px)', offset: 0.66 },
        { transform: 'rotate(60deg) translateY(-2px)', offset: 0.8 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 1480);
      animate(armR, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(-62deg) translateY(-2px)', offset: 0.18 },
        { transform: 'rotate(-39deg) translateY(-1px)', offset: 0.34 },
        { transform: 'rotate(-65deg) translateY(-2px)', offset: 0.5 },
        { transform: 'rotate(-42deg) translateY(-1px)', offset: 0.66 },
        { transform: 'rotate(-60deg) translateY(-2px)', offset: 0.8 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 1480);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-11deg)', offset: 0.26 },
        { transform: 'rotate(9deg)', offset: 0.52 },
        { transform: 'rotate(-5deg)', offset: 0.76 },
        { transform: 'rotate(0deg)' },
      ], 1400);
      animateAll(eyeBars, [
        { transform: 'scaleY(1)' },
        { transform: 'scaleY(0.62) translateY(5px)', offset: 0.24 },
        { transform: 'scaleY(0.72) translateY(3px)', offset: 0.7 },
        { transform: 'scaleY(1) translateY(0)' },
      ], 1320);
      finishMood(token, defaultMood(), 1460);
      return;
    }

    if (name === 'doubleTake') {
      setMood('surprised', 620);
      animate(head, [
        { transform: 'rotate(0deg) translate(0, 0)' },
        { transform: 'rotate(-6deg) translate(-1px, 0)', offset: 0.2 },
        { transform: 'rotate(9deg) translate(1px, -1px)', offset: 0.44 },
        { transform: 'rotate(7deg) translate(1px, 0)', offset: 0.62 },
        { transform: 'rotate(0deg) translate(0, 0)' },
      ], 1250, 'cubic-bezier(0.2, 0.75, 0.3, 1)');
      animate(eyes, [
        { transform: 'translate(0, 0)' },
        { transform: 'translate(-2px, 0)', offset: 0.2 },
        { transform: 'translate(2px, -1px)', offset: 0.44 },
        { transform: 'translate(0, 0)' },
      ], 1250);
      animateAll(eyeBars, [
        { transform: 'scaleY(1)' },
        { transform: 'scaleY(1.18)', offset: 0.2 },
        { transform: 'scaleY(1.2)', offset: 0.48 },
        { transform: 'scaleY(1)' },
      ], 1250, 'ease-out');
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-8deg)', offset: 0.28 },
        { transform: 'rotate(11deg)', offset: 0.5 },
        { transform: 'rotate(0deg)' },
      ], 1180);
      finishMood(token, defaultMood(), 1280);
      return;
    }

    if (name === 'ponder') {
      setMood('curious', 1260);
      animate(head, [
        { transform: 'rotate(0deg) translate(0, 0)' },
        { transform: 'rotate(8deg) translate(1px, 1px)', offset: 0.3 },
        { transform: 'rotate(7deg) translate(1px, 1px)', offset: 0.68 },
        { transform: 'rotate(0deg) translate(0, 0)' },
      ], 1320, 'ease-in-out');
      animate(eyes, [
        { transform: 'translate(0, 0)' },
        { transform: 'translate(1.3px, -0.8px)', offset: 0.3 },
        { transform: 'translate(-0.7px, -0.3px)', offset: 0.68 },
        { transform: 'translate(0, 0)' },
      ], 1320, 'ease-in-out');
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(7deg)', offset: 0.34 },
        { transform: 'rotate(5deg)', offset: 0.7 },
        { transform: 'rotate(0deg)' },
      ], 1260);
      finishMood(token, defaultMood(), 1320);
      return;
    }

    if (name === 'winkFlash') {
      setMood('wink', 680);
      animate(head, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(3deg) translateY(-1px)', offset: 0.34 },
        { transform: 'rotate(2deg) translateY(0)', offset: 0.72 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 700);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-10deg)', offset: 0.32 },
        { transform: 'rotate(6deg)', offset: 0.62 },
        { transform: 'rotate(0deg)' },
      ], 720);
      animate(armR, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(-16deg) translateY(-1px)', offset: 0.34 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 680);
      finishMood(token, defaultMood(), 720);
      return;
    }

    if (name === 'excitedShiver') {
      setMood('happy', 980);
      animate(head, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(-3deg) translateY(-2px)', offset: 0.16 },
        { transform: 'rotate(3deg) translateY(-3px)', offset: 0.34 },
        { transform: 'rotate(-2deg) translateY(-2px)', offset: 0.52 },
        { transform: 'rotate(2deg) translateY(-3px)', offset: 0.7 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 900);
      animate(armL, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(18deg)', offset: 0.3 },
        { transform: 'rotate(7deg)', offset: 0.55 },
        { transform: 'rotate(14deg)', offset: 0.74 },
        { transform: 'rotate(0deg)' },
      ], 900);
      animate(armR, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-18deg)', offset: 0.3 },
        { transform: 'rotate(-7deg)', offset: 0.55 },
        { transform: 'rotate(-14deg)', offset: 0.74 },
        { transform: 'rotate(0deg)' },
      ], 900);
      animateAll(eyeBars, [
        { transform: 'scaleY(1)' },
        { transform: 'scaleY(0.58) translateY(5px)', offset: 0.32 },
        { transform: 'scaleY(0.72) translateY(3px)', offset: 0.62 },
        { transform: 'scaleY(1) translateY(0)' },
      ], 860, 'ease-out');
      finishMood(token, defaultMood(), 940);
      return;
    }

    if (name === 'cheer') {
      setMood('happy', 1180);
      animate(head, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(-2deg) translateY(-4px)', offset: 0.34 },
        { transform: 'rotate(-2deg) translateY(-3px)', offset: 0.68 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 1040);
      animate(armL, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(68deg) translateY(-2px)', offset: 0.35 },
        { transform: 'rotate(58deg) translateY(-1px)', offset: 0.7 },
        { transform: 'rotate(0deg)' },
      ], 1120);
      animate(armR, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-68deg) translateY(-2px)', offset: 0.35 },
        { transform: 'rotate(-58deg) translateY(-1px)', offset: 0.7 },
        { transform: 'rotate(0deg)' },
      ], 1120);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-10deg)', offset: 0.3 },
        { transform: 'rotate(8deg)', offset: 0.62 },
        { transform: 'rotate(0deg)' },
      ], 1080);
      animateAll(eyeBars, [
        { transform: 'scaleY(1)' },
        { transform: 'scaleY(0.66) translateY(4px)', offset: 0.34 },
        { transform: 'scaleY(0.72) translateY(3px)', offset: 0.7 },
        { transform: 'scaleY(1) translateY(0)' },
      ], 1020);
      finishMood(token, defaultMood(), 1120);
      return;
    }

    if (name === 'tinyHop') {
      setMood('happy', 800);
      animate(petSvg, [
        { transform: 'translateY(0) scale(1)' },
        { transform: 'translateY(1px) scale(1.025, 0.975)', offset: 0.18 },
        { transform: 'translateY(-6px) scale(0.985, 1.018)', offset: 0.44 },
        { transform: 'translateY(-1px) scale(1.01, 0.99)', offset: 0.7 },
        { transform: 'translateY(0) scale(1)' },
      ], 820, 'cubic-bezier(0.2, 0.85, 0.3, 1)');
      animate(head, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(-2deg) translateY(2px)', offset: 0.18 },
        { transform: 'rotate(2deg) translateY(-2px)', offset: 0.44 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 820);
      animate(armL, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(28deg) translateY(-2px)', offset: 0.4 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 800);
      animate(armR, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(-28deg) translateY(-2px)', offset: 0.4 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 800);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(15deg)', offset: 0.24 },
        { transform: 'rotate(-11deg)', offset: 0.54 },
        { transform: 'rotate(0deg)' },
      ], 820);
      finishMood(token, 'focus', 850);
      return;
    }

    if (name === 'proudPuff') {
      setMood('proud', 1220);
      animate(head, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(-3deg) translateY(-3px)', offset: 0.3 },
        { transform: 'rotate(-2deg) translateY(-3px)', offset: 0.72 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 1280, 'cubic-bezier(0.2, 0.8, 0.3, 1)');
      animate(neck, [
        { transform: 'translateY(0) scaleY(1)' },
        { transform: 'translateY(-2px) scaleY(1.05)', offset: 0.34 },
        { transform: 'translateY(-1px) scaleY(1.03)', offset: 0.72 },
        { transform: 'translateY(0) scaleY(1)' },
      ], 1260);
      animate(armL, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(35deg) translateY(-2px)', offset: 0.3 },
        { transform: 'rotate(28deg) translateY(-1px)', offset: 0.7 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 1180);
      animate(armR, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(-35deg) translateY(-2px)', offset: 0.3 },
        { transform: 'rotate(-28deg) translateY(-1px)', offset: 0.7 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 1180);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(13deg)', offset: 0.28 },
        { transform: 'rotate(9deg)', offset: 0.7 },
        { transform: 'rotate(0deg)' },
      ], 1200);
      finishMood(token, defaultMood(), 1260);
      return;
    }

    if (name === 'danceLeft') {
      setMood('happy', 760);
      animate(armL, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(48deg) translateY(-1px)', offset: 0.3 },
        { transform: 'rotate(24deg)', offset: 0.58 },
        { transform: 'rotate(0deg)' },
      ], 900);
      animate(head, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(-6deg) translateY(-1px)', offset: 0.3 },
        { transform: 'rotate(2deg) translateY(0)', offset: 0.7 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 900);
      finishMood(token, 'focus', 880);
      return;
    }

    if (name === 'danceRight') {
      setMood('happy', 760);
      animate(armR, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-48deg) translateY(-1px)', offset: 0.3 },
        { transform: 'rotate(-24deg)', offset: 0.58 },
        { transform: 'rotate(0deg)' },
      ], 900);
      animate(head, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(6deg) translateY(-1px)', offset: 0.3 },
        { transform: 'rotate(-2deg) translateY(0)', offset: 0.7 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 900);
      finishMood(token, 'focus', 880);
      return;
    }

    if (name === 'danceSpin') {
      setMood('surprised', 520);
      animate(head, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(-9deg) translateY(-2px)', offset: 0.2 },
        { transform: 'rotate(8deg) translateY(-1px)', offset: 0.44 },
        { transform: 'rotate(-5deg)', offset: 0.67 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 1120, 'cubic-bezier(0.3, 0.1, 0.3, 1)');
      animate(armL, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(52deg)', offset: 0.24 },
        { transform: 'rotate(18deg)', offset: 0.52 },
        { transform: 'rotate(44deg)', offset: 0.74 },
        { transform: 'rotate(0deg)' },
      ], 1120);
      animate(armR, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-52deg)', offset: 0.24 },
        { transform: 'rotate(-18deg)', offset: 0.52 },
        { transform: 'rotate(-44deg)', offset: 0.74 },
        { transform: 'rotate(0deg)' },
      ], 1120);
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(16deg)', offset: 0.22 },
        { transform: 'rotate(-12deg)', offset: 0.5 },
        { transform: 'rotate(7deg)', offset: 0.74 },
        { transform: 'rotate(0deg)' },
      ], 1080);
      finishMood(token, 'focus', 1120);
    }
  }

  function pulseExpression(name, strength = 0.6) {
    if (!eyeBars.length || paused || reduceMotion) return;
    const magnitude = 0.68 + Math.min(1, strength) * 0.2;
    animateAll(eyeBars, [
      { transform: 'scaleY(1)' },
      { transform: `scaleY(${magnitude.toFixed(2)})`, offset: 0.42 },
      { transform: 'scaleY(1)' },
    ], 220, 'ease-out');
    if (strength > 0.55) {
      animate(antenna, [
        { transform: 'rotate(0deg)' },
        { transform: `rotate(${(strength * 8).toFixed(1)}deg)`, offset: 0.42 },
        { transform: 'rotate(0deg)' },
      ], 310, 'ease-out');
    }
  }

  const MATRIX_TRAIL_COLORS = ['#e2ffec', '#67ff9c', '#3de076', '#21b655', '#15843c', '#0e5b29'];
  const MATRIX_TRAIL_OPACITY = ['1', '0.92', '0.70', '0.48', '0.30', '0.18'];

  function paintMatrixColumn(col, flipBits) {
    const n = col.cells.length;
    for (let r = 0; r < n; r += 1) {
      const cell = col.cells[r];
      const dist = col.head - r;
      if (dist >= 0 && dist <= col.trailLen) {
        const idx = Math.min(dist, MATRIX_TRAIL_COLORS.length - 1);
        cell.setAttribute('fill', MATRIX_TRAIL_COLORS[idx]);
        cell.setAttribute('fill-opacity', MATRIX_TRAIL_OPACITY[idx]);
        if (flipBits && (dist === 0 || (dist === 1 && Math.random() < 0.45))) {
          cell.textContent = Math.random() < 0.5 ? '0' : '1';
        }
      } else {
        cell.setAttribute('fill', '#105428');
        cell.setAttribute('fill-opacity', '0.09');
      }
    }
  }

  function stepMatrixRain(advanceAll = false) {
    matrixColumns.forEach((col) => {
      const span = col.cells.length + col.trailLen + 2;
      if (advanceAll) {
        paintMatrixColumn(col, false);
        return;
      }
      col.tickCount += 1;
      if (col.tickCount < col.ticksPerStep) return;
      col.tickCount = 0;
      col.head = (col.head + 1) % span;
      if (col.head === 0) {
        col.ticksPerStep = Math.random() < 0.35 ? 2 : 1;
      }
      paintMatrixColumn(col, true);
    });
  }

  function refreshMatrix() {
    const snapHeads = [6, 2, 8, 4, 7, 1, 5, 3];
    matrixColumns.forEach((col, i) => {
      col.head = snapHeads[i % snapHeads.length];
      col.cells.forEach((cell, r) => {
        cell.textContent = ((i * 3 + r * 5) % 2 === 0) ? '0' : '1';
      });
      paintMatrixColumn(col, false);
    });
  }

  function stopMatrix() {
    window.clearInterval(matrixTimer);
    matrixTimer = 0;
  }

  function startMatrix() {
    stopMatrix();
    if (mode !== 'sleep' || paused || document.hidden) return;
    stepMatrixRain(true);
    if (reduceMotion) return;
    // 仅在睡眠且窗口可见时驱动 8 列 01 二进制代码雨，不改 SVG transform 避免整层重排。
    matrixTimer = window.setInterval(() => {
      if (mode !== 'sleep' || paused || document.hidden) return;
      stepMatrixRain(false);
    }, 150);
  }

  function setMode(nextMode) {
    if (mode === nextMode && !snapLock) return;
    mode = nextMode;
    cancelActions();
    window.clearTimeout(idleTimer);
    idleTimer = 0;
    setMood(defaultMood());
    if (mode === 'sleep') {
      stopMatrix();
      startMatrix();
    } else {
      stopMatrix();
      queueIdle(random(2400, 4300));
    }
  }

  function sleep() {
    snapLock = false;
    tracking = false;
    mode = 'sleep';
    cancelActions();
    window.clearTimeout(idleTimer);
    idleTimer = 0;
    stopMatrix();
    setMood('sleep');
    startMatrix();
  }

  function wake() {
    snapLock = false;
    mode = 'awake';
    cancelActions();
    stopMatrix();
    setMood('surprised', 460);
    perform('startup');
    if (!tracking) queueIdle(random(3300, 5200));
  }

  function play() {
    snapLock = false;
    mode = 'dance';
    cancelActions();
    stopMatrix();
    setMood('focus');
    if (!tracking) queueIdle(random(2500, 4100));
  }

  function pause() {
    snapLock = false;
    mode = 'awake';
    cancelActions();
    stopMatrix();
    setMood('idle');
    if (!tracking) queueIdle(random(3000, 5000));
  }

  function hover() {
    if (mode === 'sleep') return;
    snapLock = false;
    mode = 'hover';
    setMood('curious', 2400);
    if (clock() >= busyUntil) {
      perform(choice(['curiousPeek', 'listenTilt', 'surprisedLook', 'doubleWave', 'quickNod', 'happyWave']));
    }
    queueIdle(random(2200, 3900));
  }

  function leave() {
    tracking = false;
    if (mode === 'hover') {
      mode = 'awake';
      setMood('idle');
      queueIdle(random(3000, 5000));
    } else if (mode === 'dance') {
      setMood('focus');
      queueIdle(random(2200, 3900));
    } else if (mode === 'awake') {
      // track() 会清掉 idleTimer，若离开时正好停在 awake，需要重新排上空闲小动作，
      // 否则会一直呆站到下次播放或入睡。
      setMood('idle');
      queueIdle(random(3000, 5000));
    }
  }

  // Cursor resting on Lumi: hold a steady pose and let the renderer's
  // head-look variables do all the movement. No idle gestures, no sway.
  function track() {
    if (mode === 'sleep') return;
    tracking = true;
    snapLock = false;
    cancelActions();
    window.clearTimeout(idleTimer);
    idleTimer = 0;
    setMood('curious');
  }

  function interact() {
    if (!moveIdle()) {
      setMood('happy', 650);
      return;
    }
    perform(
      choice(
        mode === 'dance'
          ? ['danceSpin', 'tinyHop', 'proudPuff', 'doubleWave', 'happyPulse', 'quickNod']
          : [
              'winkFlash',
              'doubleWave',
              'proudPuff',
              'surprisedLook',
              'happyWave',
              'quickNod',
              'doubleNod',
              'happyPulse',
            ]
      )
    );
    queueIdle(random(2600, 4300));
  }

  function beat(strength = 0.6) {
    if (mode !== 'dance' || paused || document.hidden) return;
    beatCount += 1;
    pulseExpression('focus', strength);
    if (beatCount % 8 === 0) {
      setMood(choice(['happy', 'surprised']), 340);
    }
    if (strength > 0.5 && clock() - lastRaiseAt > 340 && !reduceMotion) {
      lastRaiseAt = clock();
      const side = lastRaiseSide === 0 ? 1 : 0;
      lastRaiseSide = side;
      const arm = side === 0 ? armL : armR;
      const forearm = side === 0 ? forearmL : forearmR;
      const lift = 54 + strength * 16;

      if (arm) {
        animate(arm, [
          { transform: 'rotate(0deg) translateY(0)' },
          {
            transform: `rotate(${side === 0 ? lift : -lift}deg) translateY(-3px)`,
            offset: 0.34,
          },
          {
            transform: `rotate(${side === 0 ? lift - 6 : -(lift - 6)}deg) translateY(-1px)`,
            offset: 0.62,
          },
          { transform: 'rotate(0deg) translateY(0)' },
        ], 380, 'cubic-bezier(0.2, 0.9, 0.25, 1)');
      }

      if (forearm) {
        animate(forearm, [
          { transform: 'rotate(0deg)' },
          { transform: `rotate(${side === 0 ? -46 : 46}deg)`, offset: 0.34 },
          { transform: `rotate(${side === 0 ? -38 : 38}deg)`, offset: 0.62 },
          { transform: 'rotate(0deg)' },
        ], 380, 'cubic-bezier(0.2, 0.9, 0.25, 1)');
      }

      animate(petSvg, [
        { transform: 'translateY(0) scale(1)' },
        { transform: 'translateY(2px) scale(1.02, 0.98)', offset: 0.2 },
        { transform: `translateY(-${8 + strength * 5}px) scale(0.99, 1.01)`, offset: 0.42 },
        { transform: 'translateY(0) scale(1)' },
      ], 360, 'cubic-bezier(0.2, 0.85, 0.3, 1)');
      setMood(choice(['happy', 'proud']), 320);
    }
    if (!tracking && clock() - lastBeatAccentAt > 1800 && strength > 0.58) {
      lastBeatAccentAt = clock();
      animate(head, [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: `rotate(${strength > 0.8 ? -4 : 3}deg) translateY(${strength > 0.8 ? 2 : -1}px)`, offset: 0.34 },
        { transform: 'rotate(0deg) translateY(0)' },
      ], 440, 'ease-out');
    }
  }

  function pauseAll() {
    paused = true;
    cancelActions();
    stopMatrix();
    window.clearTimeout(idleTimer);
    idleTimer = 0;
    window.clearTimeout(moodTimer);
  }

  function resume() {
    paused = false;
    setMood(defaultMood());
    if (mode === 'sleep') startMatrix();
    if (moveIdle()) queueIdle(random(700, 1500));
  }

  function snapshot(name) {
    snapLock = true;
    cancelActions();
    window.clearTimeout(idleTimer);
    idleTimer = 0;
    stopMatrix();
    if (name === 'sleep') {
      mode = 'sleep';
      setMood('sleep');
      refreshMatrix();
    } else if (name === 'dance') {
      mode = 'dance';
      setMood('focus');
    } else {
      mode = name === 'wake' ? 'hover' : mode;
      setMood(name === 'wake' ? 'curious' : defaultMood());
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pauseAll();
    else resume();
  });

  window.lumiMotion = {
    sleep,
    wake,
    play,
    pause,
    hover,
    track,
    leave,
    interact,
    beat,
    pauseAll,
    resume,
    snapshot,
  };

  setMood('sleep');
  startMatrix();
})();
