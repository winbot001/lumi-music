'use strict';

/* ---------------------------------------------------------------
   Lumi · expressive motion layer v1

   The player controller owns interaction state. This module turns that
   state into a declarative stance / sequence / atom performance directed
   by the anti-repeat director, and keeps the legacy window.lumiMotion API.

   数据全部来自 renderer/pet-motion-library.js；本文件只负责 DOM 合成：
   - Stance 基础姿势写入 CSS 变量
   - Atom 关键帧经 ARM_LIMITS 几何包络钳制后交给 Web Animations
   - Sequence 按声明式时间线逐步推进
   - 睡眠矩阵代码雨保留原实现
---------------------------------------------------------------*/

(() => {
  const LIB = window.LumiMotionLibrary;
  const PERF_UP = window.__lumiPerformanceV2 === true;
  const DIRECTOR_FACTORY = window.LumiMotionDirector;
  if (!LIB || !DIRECTOR_FACTORY) {
    // 库缺失时保持静默：桌宠表现层不得影响播放器控制。
    return;
  }

  const body = document.body;
  const root = document.documentElement;
  const petSvg = document.getElementById('petSvg');
  const head = document.getElementById('head');
  const neck = document.getElementById('neck');
  const armL = document.getElementById('armL');
  const armR = document.getElementById('armR');
  const forearmL = document.getElementById('forearmL');
  const forearmR = document.getElementById('forearmR');
  const shoulderRigL = document.getElementById('shoulderRigL');
  const shoulderRigR = document.getElementById('shoulderRigR');
  const antenna = document.getElementById('antenna');
  const eyes = document.querySelector('.eyes');
  const eyeBars = [...document.querySelectorAll('.eye-bar')];
  const eyeCores = [...document.querySelectorAll('.eye-core')];
  const sideLightLeft = document.querySelector('.side-light-left');
  const sideLightRight = document.querySelector('.side-light-right');
  const visorDisplay = document.querySelector('.visor-display');
  const visorEqBars = [...document.querySelectorAll('[data-eq-bar]')];
  // Pack A：纯矢量按需道具层（敲木鱼 / 打字 / 扫地 / 能量杯）。
  const propLayer = document.getElementById('propLayer');
  const matrixColumns = [...document.querySelectorAll('[data-rain-column]')].map((col, idx) => ({
    el: col,
    cells: [...col.querySelectorAll('[data-matrix]')],
    head: (idx * 3) % 13,
    trailLen: 5 + (idx % 2),
    ticksPerStep: idx % 3 === 0 ? 2 : 1,
    tickCount: idx % 2,
  }));

  const MOODS = LIB.MOODS;
  const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let reduceMotion = !!motionQuery?.matches;
  motionQuery?.addEventListener?.('change', (event) => {
    reduceMotion = event.matches;
    if (reduceMotion) {
      cancelActions();
      clearIdleTimer();
      stopMatrix();
    } else if (!state.paused && !document.hidden) {
      resume();
    }
  });
  const previewParams =
    typeof URLSearchParams === 'function' ? new URLSearchParams(window.location.search) : null;
  const isPreview = !!(previewParams && previewParams.get('preview') === '1');
  window.LUMI_PET_PREVIEW = isPreview;
  if (isPreview) body.classList.add('preview');

  // Phase 2：分档能量窗口与面罩微屏。模块缺失时整体降级，不影响原有表现。
  const ENERGY = window.LumiBeatEnergy || null;
  const tierDebouncer = ENERGY ? ENERGY.createTierDebouncer() : null;
  const VISOR_MODES = ['auto', 'eq', 'wave', 'radar', 'ring', 'glyph', 'off'];
  const EQ_BASE = [0.3, 0.52, 0.78, 0.5, 0.34];

  let companionPhase = '';
  let videoPerformanceActive = false;
  const PHASE_MOODS = { listening:'listen', thinking:'thinking', searching:'curious', executing:'focus' };
  const animationTargets = new Map();
  const actionTimers = new Set();
  const director = DIRECTOR_FACTORY.createDirector({ library: LIB, now: () => clock() });

  const state = {
    mode: 'sleep',
    paused: false,
    snapLock: false,
    tracking: false,
    auto: true,
    stance: 'calm_float',
    mood: 'sleep',
    atom: null,
    sequence: null,
    armOverride: null,
    busyUntil: 0,
    pokeTimes: [],
    overheatUntil: 0,
    // Phase 2 表演状态
    visorMode: 'auto',
    speaking: false,
    chargingCore: false,
    stanceLock: false,
    longpress: false,
    dizzyUntil: 0,
    // Pack A · 生活化活动
    activity: null,
    woodTaps: 0,
  };

  let idleTimer = 0;
  let matrixTimer = 0;
  let moodTimer = 0;
  let stanceTimer = 0;
  let eqDecayTimer = 0;
  let struggleAnim = null;
  let actionToken = 0;
  let beatCount = 0;
  let lastBeatAccentAt = 0;
  let lastRaiseAt = 0;
  let lastRaiseSide = -1;

  const clock = () => performance.now();
  const random = (min, max) => min + Math.random() * (max - min);
  const choice = (items) => items[Math.floor(Math.random() * items.length)];

  // ------------------------------------------------------------- helpers

  function setVar(name, value) {
    root.style.setProperty(name, value);
  }

  function setMood(name, duration = 0) {
    const next = MOODS.includes(name) ? name : defaultMood();
    window.clearTimeout(moodTimer);
    body.classList.remove(...MOODS.map((mood) => `mood-${mood}`));
    body.classList.add(`mood-${next}`);
    state.mood = next;
    applyVisorMode();
    if (!duration || !Number.isFinite(duration)) return;
    moodTimer = window.setTimeout(() => {
      if (!state.paused && !document.hidden) setMood(defaultMood());
    }, duration);
  }

  function stanceData(id = state.stance) {
    return LIB.STANCES[id] || LIB.STANCES.calm_float;
  }

  function defaultMood() {
    if (state.mode === 'sleep') return 'sleep';
    if (PERF_UP && PHASE_MOODS[companionPhase] && !state.stanceLock && !state.activity) return PHASE_MOODS[companionPhase];
    const stance = stanceData();
    if (stance.mood && stance.mood !== 'deep_sleep') return stance.mood;
    if (state.mode === 'dance') return 'focus';
    if (state.mode === 'hover') return 'curious';
    return 'idle';
  }

  function animate(target, frames, duration = 500, easing = 'cubic-bezier(0.22, 0.8, 0.36, 1)') {
    if (!target || reduceMotion || state.paused || typeof target.animate !== 'function') {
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
    const isPerformanceSequence = PERF_UP && !!state.sequence;
    if (PERF_UP && Array.isArray(frames) && frames.length > 1) {
      const first = frames[0], last = frames[frames.length - 1];
      if (isPerformanceSequence && frames.length === 2) {
        // Eyes lead, head follows, shoulder/elbow/antenna resolve with inertia.
        const delay = target === eyes ? 0 : target === head ? .045 : target === petSvg ? .025 :
          target === antenna ? .14 : [forearmL,forearmR].includes(target) ? .13 :
          [armL,armR,shoulderRigL,shoulderRigR].includes(target) ? .08 : .035;
        frames = delay ? [{...first,offset:0},{...first,offset:delay,easing:'cubic-bezier(.30,0,.30,1)'},{...last,offset:1}] :
          [{...first,offset:0,easing:'cubic-bezier(.30,0,.30,1)'},{...last,offset:1}];
      } else if (state.atom) {
        frames = frames.map((frame,i)=>({...frame,easing:i===frames.length-1?'linear':'cubic-bezier(.31,.12,.27,.98)'}));
      }
      easing='linear';
    }
    const animation = target.animate(frames, { duration, easing, fill: 'both' });
    animationTargets.set(target, animation);
    return animation.finished
      .catch(() => {
        /* a newer gesture replaced this one */
      })
      .finally(() => {
        // A theatre beat must persist until the next beat. Legacy cancelled at every
        // keyframe boundary and visibly snapped to the default pose during holds.
        if (isPerformanceSequence && state.sequence && animationTargets.get(target) === animation && animation.playState === 'finished') return;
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

  function animateAll(targets, framesOrFactory, duration = 500, easing) {
    return Promise.all(targets.map((target) => animate(target, framesOrFactory, duration, easing)));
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
    state.busyUntil = 0;
    state.atom = null;
    state.sequence = null;
    clearActionTimers();
    cancelAnimations();
  }

  function afterAction(token, delay, callback) {
    const id = window.setTimeout(() => {
      actionTimers.delete(id);
      if (token !== actionToken || state.paused || document.hidden) return;
      callback();
    }, Math.max(0, delay));
    actionTimers.add(id);
  }

  function moveIdle() {
    return !state.paused && !state.snapLock && !document.hidden && state.mode !== 'sleep' &&
      (!PERF_UP || (!companionPhase && !state.speaking && !videoPerformanceActive));
  }

  // ------------------------------------------------------------- pose vars

  function clearStanceTimer() {
    window.clearTimeout(stanceTimer);
    stanceTimer = 0;
  }

  function applyArmVars(side, pose) {
    const p = LIB.clampPose(side, pose);
    const key = side === 'L' ? 'l' : 'r';
    setVar(`--arm-${key}-rot`, `${side === 'R' ? -p.lift : p.lift}deg`);
    setVar(`--forearm-${key}-rot`, `${side === 'R' ? p.fold : -p.fold}deg`);
    setVar(`--rig-shrug-${key}`, `${p.shrug}px`);
  }

  function resetArmVarsToStance() {
    state.armOverride = null;
    const stance = stanceData();
    applyArmVars('L', stance.arms.L);
    applyArmVars('R', stance.arms.R);
  }

  function applyStance(id, options = {}) {
    if (!LIB.STANCES[id]) return null;
    if (state.mode === 'sleep' && !options.force) {
      state.stance = 'deep_sleep';
      return state.stance;
    }
    // 切到非活动姿态时，活动循环必须一起收掉，避免道具层还亮着人却在待机。
    if (state.activity && !ACTIVITIES.includes(id)) stopActivity({ keepStance: true });
    const stance = LIB.STANCES[id];
    state.stance = id;
    state.armOverride = null;
    body.dataset.stance = id;
    body.className = body.className
      .split(/\s+/)
      .filter((name) => !name.startsWith('stance-'))
      .join(' ');
    body.classList.add(`stance-${id}`);
    setVar('--stance-head-tilt', `${stance.head.tilt}deg`);
    setVar('--stance-head-rise', `${stance.head.rise}px`);
    setVar('--stance-eye-x', `${stance.eyes.x}px`);
    setVar('--stance-eye-y', `${stance.eyes.y}px`);
    setVar('--stance-antenna-tilt', `${stance.antenna.tilt}deg`);
    setVar('--stance-antenna-scale', String(stance.antenna.scaleY));
    setVar('--stance-breath', String(stance.breathScale));
    const temp = LIB.coreTemp(stance.core.temperature);
    setVar('--stance-core-tint', temp.tint);
    applyArmVars('L', stance.arms.L);
    applyArmVars('R', stance.arms.R);
    state.atom = null;
    state.sequence = null;
    if (!options.keepMood) setMood(stance.mood);
    clearStanceTimer();
    applyVisorMode();
    return id;
  }

  function currentArmPose() {
    if (state.armOverride) {
      return {
        L: { ...state.armOverride.L },
        R: { ...state.armOverride.R },
      };
    }
    const stance = stanceData();
    return {
      L: LIB.clampPose('L', stance.arms.L),
      R: LIB.clampPose('R', stance.arms.R),
    };
  }

  function readTransform(element) {
    if (!element) return null;
    const raw = window.getComputedStyle(element).transform;
    if (!raw || raw === 'none') return { angle: 0, f: 0 };
    try {
      const matrix = new DOMMatrixReadOnly(raw);
      return { angle: (Math.atan2(matrix.b, matrix.a) * 180) / Math.PI, f: matrix.f };
    } catch {
      return null;
    }
  }

  // 调试栏用实时角度：直接读 WAAPI/CSS 过渡后的计算值，而不是只显示 Stance 基准姿势。
  function readComputedArmPose(side) {
    const arm = readTransform(side === 'L' ? armL : armR);
    const forearm = readTransform(side === 'L' ? forearmL : forearmR);
    const rig = readTransform(side === 'L' ? shoulderRigL : shoulderRigR);
    if (!arm || !forearm || !rig) return null;
    return LIB.clampPose(side, {
      lift: side === 'R' ? -arm.angle : arm.angle,
      fold: side === 'R' ? forearm.angle : -forearm.angle,
      shrug: -rig.f,
    });
  }

  function applyArmPose(pose, options = {}) {
    const next = {
      L: LIB.clampArmPose('L', pose.L || currentArmPose().L),
      R: LIB.clampArmPose('R', pose.R || currentArmPose().R),
    };
    state.armOverride = options.override === false ? null : next;
    applyArmVars('L', next.L);
    applyArmVars('R', next.R);
    return next;
  }

  // ------------------------------------------------------------- atom compile

  function normalizeParams(params = {}) {
    const mirror = params.mirror === -1 || params.mirror === 1 ? params.mirror : Math.random() < 0.5 ? -1 : 1;
    const speed = LIB.clamp(params.speed == null ? random(...LIB.ARM_LIMITS.speed) : params.speed, ...LIB.ARM_LIMITS.speed);
    const intensity = LIB.clamp(
      params.intensity == null ? random(...LIB.ARM_LIMITS.intensity) : params.intensity,
      ...LIB.ARM_LIMITS.intensity
    );
    return { mirror, speed, intensity };
  }

  function armTransform(side, lift) {
    return `rotate(${side === 'R' ? -lift : lift}deg)`;
  }

  function forearmTransform(side, fold) {
    return `rotate(${side === 'R' ? fold : -fold}deg)`;
  }

  function compileArmFrames(side, frames, basePose, intensity) {
    return frames.map(([at, delta]) => {
      const pose = LIB.clampArmPose(side, {
        lift: basePose.lift + (delta.lift || 0) * intensity,
        fold: basePose.fold + (delta.fold || 0) * intensity,
        shrug: basePose.shrug + (delta.shrug || 0) * intensity,
      });
      return {
        at,
        pose,
        arm: armTransform(side, pose.lift),
        forearm: forearmTransform(side, pose.fold),
        rig: `translateY(${(-pose.shrug).toFixed(2)}px)`,
      };
    });
  }

  function frameList(frames, mapper) {
    return frames.map(([at, value]) => {
      const frame = mapper(value, at);
      frame.offset = at;
      return frame;
    });
  }

  function playAtom(id, options = {}) {
    const atom = LIB.ATOMS[id];
    if (!atom) return false;
    if (reduceMotion && !options.force) return false;
    const params = normalizeParams(options.params || options);
    const stance = stanceData();
    const duration = Math.max(
      220,
      Math.round((atom.duration || 900) / LIB.clamp(params.speed, ...LIB.ARM_LIMITS.speed))
    );
    const token = beginAction(duration, options.force);
    if (!token) return false;

    state.atom = id;
    state.sequence = null;
    if (state.armOverride) resetArmVarsToStance();
    const lateral = atom.mirror === 'lateral' ? params.mirror : 1;
    const swapSides = atom.mirror === 'side' && params.mirror === -1;
    const easing = atom.easing || 'cubic-bezier(0.22, 0.8, 0.36, 1)';
    setMood(atom.mood || defaultMood(), Math.max(260, duration * (PERF_UP ? .94 : .82)));

    if (atom.head) {
      animate(
        head,
        frameList(atom.head, (value) => ({
          transform:
            `rotate(${(stance.head.tilt + (value.tilt || 0) * params.intensity * lateral).toFixed(2)}deg) ` +
            `translate(${((value.x || 0) * params.intensity * lateral).toFixed(2)}px, ` +
            `${((stance.head.rise + (value.rise || 0) * params.intensity)).toFixed(2)}px)`,
        })),
        duration,
        easing
      );
    }
    if (atom.eyes) {
      animate(
        eyes,
        frameList(atom.eyes, (value) => ({
          transform:
            `translate(${(stance.eyes.x + (value.x || 0) * params.intensity * lateral).toFixed(2)}px, ` +
            `${(stance.eyes.y + (value.y || 0) * params.intensity).toFixed(2)}px)`,
        })),
        duration,
        easing
      );
    }
    if (atom.antenna) {
      animate(
        antenna,
        frameList(atom.antenna, (value) => ({
          transform:
            `rotate(${(stance.antenna.tilt + (value.tilt || 0) * params.intensity * lateral).toFixed(2)}deg) ` +
            `scaleY(${(stance.antenna.scaleY * (value.scaleY == null ? 1 : value.scaleY)).toFixed(3)})`,
        })),
        duration,
        easing
      );
    }
    if (atom.neck) {
      animate(
        neck,
        frameList(atom.neck, (value) => ({
          transform:
            `translateY(${(value.y || 0).toFixed(2)}px) ` +
            `rotate(${(value.tilt || 0).toFixed(2)}deg) ` +
            `scaleY(${(value.scaleY == null ? 1 : value.scaleY).toFixed(3)})`,
        })),
        duration,
        easing
      );
    }
    if (atom.eyeBars && eyeBars.length) {
      const frames = frameList(atom.eyeBars, (value) => ({ transform: `scaleY(${(value.scaleY == null ? 1 : value.scaleY).toFixed(3)})` }));
      animateAll(eyeBars, frames, duration, easing);
    }
    if (atom.body) {
      animate(
        petSvg,
        frameList(atom.body, (value) => ({
          transform:
            `translateY(${(value.y || 0).toFixed(2)}px) ` +
            `scale(${(value.scaleX == null ? 1 : value.scaleX).toFixed(3)}, ${(value.scaleY == null ? 1 : value.scaleY).toFixed(3)})`,
        })),
        duration,
        easing
      );
    }
    if (atom.arms) {
      for (const sourceSide of ['L', 'R']) {
        const frames = atom.arms[sourceSide];
        if (!frames) continue;
        const side = swapSides ? (sourceSide === 'L' ? 'R' : 'L') : sourceSide;
        const basePose = LIB.clampPose(side, stance.arms[side]);
        const compiled = compileArmFrames(side, frames, basePose, params.intensity);
        const targetArm = side === 'L' ? armL : armR;
        const targetForearm = side === 'L' ? forearmL : forearmR;
        const targetRig = side === 'L' ? shoulderRigL : shoulderRigR;
        animate(targetArm, compiled.map(({ at, arm }) => ({ offset: at, transform: arm })), duration, easing);
        animate(targetForearm, compiled.map(({ at, forearm }) => ({ offset: at, transform: forearm })), duration, easing);
        if (targetRig) {
          animate(targetRig, compiled.map(({ at, rig }) => ({ offset: at, transform: rig })), duration, easing);
        }
      }
    }

    finishMood(token, defaultMood(), duration);
    return true;
  }

  // ------------------------------------------------------------- sequence play

  function sequencePoseFromStance() {
    const stance = stanceData();
    return {
      head: { tilt: 0, rise: 0, x: 0 },
      eyes: { x: 0, y: 0 },
      antenna: { tilt: 0, scaleY: 1 },
      arms: {
        L: { lift: stance.arms.L.lift, fold: stance.arms.L.fold, shrug: stance.arms.L.shrug },
        R: { lift: stance.arms.R.lift, fold: stance.arms.R.fold, shrug: stance.arms.R.shrug },
      },
      body: { y: 0, scaleX: 1, scaleY: 1 },
      neck: { y: 0, scaleY: 1, tilt: 0 },
      eyeBars: { scaleY: 1 },
      sideLights: null,
    };
  }

  function mergeSequencePose(target, step) {
    if (step.head) Object.assign(target.head, step.head);
    if (step.eyes) Object.assign(target.eyes, step.eyes);
    if (step.antenna) Object.assign(target.antenna, step.antenna);
    if (step.body) Object.assign(target.body, step.body);
    if (step.neck) Object.assign(target.neck, step.neck);
    if (step.eyeBars) Object.assign(target.eyeBars, step.eyeBars);
    if (step.sideLights) target.sideLights = { ...step.sideLights };
    if (step.arms) {
      for (const side of ['L', 'R']) {
        if (step.arms[side]) {
          Object.assign(target.arms[side], step.arms[side]);
          const clamped = LIB.clampArmPose(side, target.arms[side]);
          target.arms[side] = { lift: clamped.lift, fold: clamped.fold, shrug: clamped.shrug };
        }
      }
    }
  }

  function animateSequenceStep(previous, target, duration, easing) {
    const stance = stanceData();
    const headFrom = `rotate(${(stance.head.tilt + previous.head.tilt).toFixed(2)}deg) translate(${previous.head.x.toFixed(2)}px, ${(
      stance.head.rise + previous.head.rise
    ).toFixed(2)}px)`;
    const headTo = `rotate(${(stance.head.tilt + target.head.tilt).toFixed(2)}deg) translate(${target.head.x.toFixed(2)}px, ${(
      stance.head.rise + target.head.rise
    ).toFixed(2)}px)`;
    animate(head, [{ transform: headFrom }, { transform: headTo }], duration, easing);

    const eyesFrom = `translate(${(stance.eyes.x + previous.eyes.x).toFixed(2)}px, ${(stance.eyes.y + previous.eyes.y).toFixed(2)}px)`;
    const eyesTo = `translate(${(stance.eyes.x + target.eyes.x).toFixed(2)}px, ${(stance.eyes.y + target.eyes.y).toFixed(2)}px)`;
    animate(eyes, [{ transform: eyesFrom }, { transform: eyesTo }], duration, easing);

    const antennaFrom = `rotate(${(stance.antenna.tilt + previous.antenna.tilt).toFixed(2)}deg) scaleY(${(
      stance.antenna.scaleY * previous.antenna.scaleY
    ).toFixed(3)})`;
    const antennaTo = `rotate(${(stance.antenna.tilt + target.antenna.tilt).toFixed(2)}deg) scaleY(${(
      stance.antenna.scaleY * target.antenna.scaleY
    ).toFixed(3)})`;
    animate(antenna, [{ transform: antennaFrom }, { transform: antennaTo }], duration, easing);

    animate(
      neck,
      [
        { transform: `translateY(${previous.neck.y}px) rotate(${previous.neck.tilt}deg) scaleY(${previous.neck.scaleY})` },
        { transform: `translateY(${target.neck.y}px) rotate(${target.neck.tilt}deg) scaleY(${target.neck.scaleY})` },
      ],
      duration,
      easing
    );

    animate(
      petSvg,
      [
        { transform: `translateY(${previous.body.y}px) scale(${previous.body.scaleX}, ${previous.body.scaleY})` },
        { transform: `translateY(${target.body.y}px) scale(${target.body.scaleX}, ${target.body.scaleY})` },
      ],
      duration,
      easing
    );

    if (eyeBars.length) {
      animateAll(
        eyeBars,
        [
          { transform: `scaleY(${previous.eyeBars.scaleY})` },
          { transform: `scaleY(${target.eyeBars.scaleY})` },
        ],
        duration,
        easing
      );
    }

    for (const side of ['L', 'R']) {
      const prevPose = LIB.clampPose(side, previous.arms[side]);
      const nextPose = LIB.clampArmPose(side, target.arms[side]);
      target.arms[side] = { lift: nextPose.lift, fold: nextPose.fold, shrug: nextPose.shrug };
      const targetArm = side === 'L' ? armL : armR;
      const targetForearm = side === 'L' ? forearmL : forearmR;
      const targetRig = side === 'L' ? shoulderRigL : shoulderRigR;
      animate(
        targetArm,
        [{ transform: armTransform(side, prevPose.lift) }, { transform: armTransform(side, nextPose.lift) }],
        duration,
        easing
      );
      animate(
        targetForearm,
        [{ transform: forearmTransform(side, prevPose.fold) }, { transform: forearmTransform(side, nextPose.fold) }],
        duration,
        easing
      );
      if (targetRig) {
        animate(
          targetRig,
          [
            { transform: `translateY(${(-prevPose.shrug).toFixed(2)}px)` },
            { transform: `translateY(${(-nextPose.shrug).toFixed(2)}px)` },
          ],
          duration,
          easing
        );
      }
    }

    if (target.sideLights) {
      if (sideLightLeft) {
        animate(sideLightLeft, [{ opacity: 1 }, { opacity: target.sideLights.left }], duration, easing);
      }
      if (sideLightRight) {
        animate(sideLightRight, [{ opacity: 1 }, { opacity: target.sideLights.right }], duration, easing);
      }
    }
  }

  function playSequence(id, options = {}) {
    const seq = LIB.SEQUENCES[id];
    if (!seq) return false;
    if (reduceMotion && !options.force) return false;
    const token = beginAction(seq.duration, options.force);
    if (!token) return false;

    state.atom = null;
    state.sequence = id;
    if (state.armOverride) resetArmVarsToStance();
    const previous = sequencePoseFromStance();
    const target = sequencePoseFromStance();
    if (options.params && options.params.mirror === -1) {
      const swap = previous.arms.L;
      previous.arms.L = previous.arms.R;
      previous.arms.R = swap;
      const swapT = target.arms.L;
      target.arms.L = target.arms.R;
      target.arms.R = swapT;
    }
    if (seq.mood) setMood(seq.mood, PERF_UP ? 0 : Math.max(500, seq.duration * 0.5));

    for (const step of seq.steps) {
      afterAction(token, step.at, () => {
        if (step.mood) setMood(step.mood, PERF_UP ? 0 : (step.dur || 800) + 260);
        if (step.core) {
          const temp = LIB.coreTemp(step.core.temperature);
          setVar('--stance-core-tint', temp.tint);
        }
        mergeSequencePose(target, step);
        const stepDuration = step.dur || 800;
        animateSequenceStep(
          { ...previous, head: { ...previous.head }, eyes: { ...previous.eyes }, antenna: { ...previous.antenna }, body: { ...previous.body }, neck: { ...previous.neck }, eyeBars: { ...previous.eyeBars }, arms: { L: { ...previous.arms.L }, R: { ...previous.arms.R } }, sideLights: previous.sideLights },
          target,
          stepDuration,
          step.easing || 'cubic-bezier(0.22, 0.8, 0.36, 1)'
        );
        // 冻结本步结束姿态，供下一步从当前值继续。
        previous.head = { ...target.head };
        previous.eyes = { ...target.eyes };
        previous.antenna = { ...target.antenna };
        previous.body = { ...target.body };
        previous.neck = { ...target.neck };
        previous.eyeBars = { ...target.eyeBars };
        previous.arms = { L: { ...target.arms.L }, R: { ...target.arms.R } };
        previous.sideLights = target.sideLights ? { ...target.sideLights } : null;
      });
    }

    afterAction(token, seq.duration + 30, () => {
      if (PERF_UP) cancelAnimations();
      if (seq.endStance && LIB.STANCES[seq.endStance]) {
        applyStance(seq.endStance, { keepMood: true });
      }
      state.sequence = null;
      setMood(defaultMood());
      state.busyUntil = 0;
    });
    return true;
  }

  // ------------------------------------------------------------- idle director

  function clearIdleTimer() {
    window.clearTimeout(idleTimer);
    idleTimer = 0;
  }

  function scheduleDirector(delay = random(2800, 5400)) {
    clearIdleTimer();
    if (!moveIdle() || reduceMotion || state.tracking || !state.auto) return;
    // 手动锁姿（含 Phase 5 专注）期间暂停自动导演，避免 focus_quiet 被换成别的姿态。
    if (state.stanceLock) return;
    idleTimer = window.setTimeout(() => {
      idleTimer = 0;
      if (!moveIdle() || state.tracking || !state.auto || state.stanceLock) return;
      if (clock() < state.busyUntil) {
        scheduleDirector(random(600, 1200));
        return;
      }
      const decision = director.choose({
        stance: state.stance,
        now: clock(),
        allowSequences: state.mode === 'dance' || stanceData().group === 'listen',
        // Pack A：待机 / 休息期由导演低频接管一段生活化活动。
        allowActivity: activityAllowed(),
      });
      if (decision.kind === 'activity' && decision.stance) {
        setActivity(decision.stance, { auto: true, dwellMs: decision.dwellMs });
        return;
      }
      if (decision.stance && LIB.STANCES[decision.stance]) {
        applyStance(decision.stance);
      }
      if (decision.kind === 'breath') {
        scheduleDirector(decision.restMs + random(400, 1200));
        return;
      }
      const played =
        decision.kind === 'sequence'
          ? playSequence(decision.id, { params: decision.params })
          : playAtom(decision.id, { params: decision.params });
      if (!played) {
        scheduleDirector(random(900, 1600));
        return;
      }
      const wait = Math.max(1600, state.busyUntil - clock() + random(900, 2400));
      scheduleDirector(wait);
    }, delay);
  }

  // ------------------------------------------------------------- actions

  function beginAction(duration, force = false) {
    if (!force && (!moveIdle() || reduceMotion)) return null;
    if (!force && clock() < state.busyUntil) return null;
    if (PERF_UP && force) cancelAnimations();
    actionToken += 1;
    clearActionTimers();
    state.busyUntil = clock() + duration;
    return actionToken;
  }

  function finishMood(token, mood = defaultMood(), delay = 0) {
    afterAction(token, delay, () => {
      state.busyUntil = 0;
      if(PERF_UP)state.atom=null;
      setMood(mood);
    });
  }

  function perform(name) {
    return playAtom(name, { force: false });
  }

  // ------------------------------------------------------------- visor mini display

  function eqBase(index) {
    return EQ_BASE[index] == null ? 0.4 : EQ_BASE[index];
  }

  // 自动模式按当前表演状态挑一层；手动 setVisorMode 时直接锁定那层。
  function effectiveVisorMode() {
    if (!visorDisplay) return 'off';
    if (state.mode === 'sleep' || state.paused || document.hidden) return 'off';
    if (state.visorMode !== 'auto') return state.visorMode;
    if (state.speaking) return PERF_UP ? 'off' : 'wave';
    if (state.mood === 'dizzy' || state.mood === 'starry' || state.mood === 'drowsy') return 'glyph';
    if (state.sequence === 'signal_hunt') return 'radar';
    if (state.activity === 'charging_sip') return 'ring';
    if (state.chargingCore || state.stance === 'focus_quiet') return 'ring';
    if (state.stance.indexOf('vibe_') === 0) return 'eq';
    if (state.stance === 'curious_scan') return 'radar';
    return 'off';
  }

  function setEqBars(strength) {
    const s = LIB.clamp(Number(strength) || 0, 0, 1);
    visorEqBars.forEach((bar, index) => {
      const accent = index === 2 ? 1 : index === 1 || index === 3 ? 0.72 : 0.46;
      const peak = Math.min(1, eqBase(index) + (0.16 + s * 0.62) * accent);
      bar.style.setProperty('--eq-k', peak.toFixed(3));
    });
  }

  function resetEqBars() {
    window.clearTimeout(eqDecayTimer);
    eqDecayTimer = 0;
    visorEqBars.forEach((bar, index) => {
      bar.style.setProperty('--eq-k', String(eqBase(index)));
    });
  }

  function applyVisorMode() {
    if (!visorDisplay) return 'off';
    const mode = effectiveVisorMode();
    if (visorDisplay.dataset.mode !== mode) visorDisplay.dataset.mode = mode;
    if (mode !== 'eq') resetEqBars();
    return mode;
  }

  function pulseVisorEq(strength) {
    if (!visorDisplay || visorDisplay.dataset.mode !== 'eq') return false;
    if (state.paused || reduceMotion || document.hidden) return false;
    setEqBars(strength);
    window.clearTimeout(eqDecayTimer);
    eqDecayTimer = window.setTimeout(() => {
      eqDecayTimer = 0;
      visorEqBars.forEach((bar, index) => {
        bar.style.setProperty('--eq-k', String(eqBase(index)));
      });
    }, 130);
    return true;
  }

  function setVisorMode(mode) {
    state.visorMode = VISOR_MODES.includes(mode) ? mode : 'auto';
    return applyVisorMode();
  }

  // ------------------------------------------------------------- focus micro hint
  //
  // Phase 5：专注最后 5 分钟只允许“无打扰微提示”。这里给面罩专注环做一次轻闪，
  // 不弹窗、不说话；样式注入仍走 CSP 允许的 inline style，不动 pet.css。

  let focusRingTimer = 0;
  let focusRingStyleReady = false;

  function ensureFocusRingStyle() {
    if (focusRingStyleReady || !document.head) return;
    focusRingStyleReady = true;
    const style = document.createElement('style');
    style.id = 'lumi-focus-ring-style';
    style.textContent =
      '@keyframes lumi-focus-ring-flash{0%{stroke-opacity:.3;stroke-width:1.4}45%{stroke-opacity:1;stroke-width:2.6}100%{stroke-opacity:.3;stroke-width:1.4}}' +
      '.visor-display.focus-ring-flash .visor-charge-ring,.visor-display.focus-ring-flash .visor-corner-bracket{' +
      'animation:lumi-focus-ring-flash .62s ease-in-out 3 both;stroke-opacity:1}';
    document.head.appendChild(style);
  }

  /**
   * 面罩专注环轻闪（默认 3 下）。只改视觉，不改变姿态与台词通道。
   * @param {number} [times]
   * @returns {boolean}
   */
  function flashFocusRing(times = 3) {
    if (!visorDisplay || state.paused || document.hidden) return false;
    ensureFocusRingStyle();
    // 保证当前确实在 ring 层：专注姿态下 auto 模式会自然落到 ring。
    if (state.visorMode !== 'auto') state.visorMode = 'auto';
    applyVisorMode();
    visorDisplay.classList.remove('focus-ring-flash');
    // 强制样式失效，连续两次提示也能重新播放动画。
    void visorDisplay.getBoundingClientRect();
    visorDisplay.classList.add('focus-ring-flash');
    const count = Math.max(1, Math.min(6, Math.floor(Number(times) || 3)));
    window.clearTimeout(focusRingTimer);
    focusRingTimer = window.setTimeout(() => {
      focusRingTimer = 0;
      visorDisplay.classList.remove('focus-ring-flash');
    }, 640 * count + 240);
    return true;
  }

  // Phase 3 台词钩子：说话时切 wave 声波面罩，并让胸口核心轻微律动。
  const speakingOwners=new Set();
  function setSpeaking(on,owner='bubble') {
    if(on)speakingOwners.add(owner);else speakingOwners.delete(owner);
    const next=speakingOwners.size>0;
    body.classList.toggle('speaking',next);
    if(next===state.speaking)return next;
    state.speaking=next;
    if(PERF_UP){
      if(next){clearIdleTimer();}
      else if(moveIdle())scheduleDirector(1400);
    }
    applyVisorMode();
    return next;
  }

  // ------------------------------------------------------------- tier auto-switch

  function stanceTier(id) {
    if (!ENERGY) return null;
    for (const tier of ENERGY.TIERS) {
      if (ENERGY.TIER_TO_STANCE[tier] === id) return tier;
    }
    return null;
  }

  function resetTierLock() {
    if (!tierDebouncer) return;
    tierDebouncer.reset(stanceTier(state.stance), clock());
  }

  // 听歌态按能量分档平滑切 vibe_*；手动锁姿 / 连戳闹别扭 / 剧场进行中都不覆盖。
  function applyTier(tier) {
    if (!ENERGY || !tierDebouncer) return false;
    if (state.mode !== 'dance' || state.stanceLock) return false;
    if (state.sequence) return false; // 剧场进行中不强行换姿
    if (state.overheatUntil > clock() || state.sequence === 'overheat_poke') return false;
    if (state.mood === 'sulky') return false;
    const target = ENERGY.TIER_TO_STANCE[tier];
    if (!target || !LIB.STANCES[target]) return false;
    if (state.stance === target) return false;
    const applied = tierDebouncer.request(tier, clock());
    if (!applied) return false;
    const nextStance = ENERGY.TIER_TO_STANCE[applied];
    if (!nextStance || state.stance === nextStance) return false;
    cancelActions();
    applyStance(nextStance);
    if (!state.tracking) scheduleDirector(random(2000, 3600));
    return true;
  }

  // ------------------------------------------------------------- part reactions

  function partReactionAllowed() {
    return state.mode !== 'sleep' && !state.paused && !reduceMotion && !document.hidden && (!PERF_UP||(!companionPhase&&!state.speaking&&!videoPerformanceActive&&!state.stanceLock));
  }

  // 摸头：眯眼开心 + 天线舒缓摆动
  function partPet() {
    if (!partReactionAllowed()) return false;
    const stance = stanceData();
    setMood('happy', 1500);
    animate(
      antenna,
      [
        { transform: `rotate(${stance.antenna.tilt}deg) scaleY(${stance.antenna.scaleY})` },
        {
          transform: `rotate(${stance.antenna.tilt + 7}deg) scaleY(${(stance.antenna.scaleY * 1.03).toFixed(3)})`,
          offset: 0.3,
        },
        {
          transform: `rotate(${stance.antenna.tilt - 5}deg) scaleY(${(stance.antenna.scaleY * 0.99).toFixed(3)})`,
          offset: 0.66,
        },
        { transform: `rotate(${stance.antenna.tilt}deg) scaleY(${stance.antenna.scaleY})` },
      ],
      1400,
      'ease-in-out'
    );
    animateAll(
      eyeBars,
      [
        { transform: 'scaleY(1)' },
        { transform: 'scaleY(0.62)', offset: 0.3 },
        { transform: 'scaleY(0.72)', offset: 0.7 },
        { transform: 'scaleY(1)' },
      ],
      1200,
      'ease-in-out'
    );
    return true;
  }

  // 戳天线：惊跳 + antennaFlick
  function partPoke(part) {
    if (!partReactionAllowed()) return false;
    if (part !== 'antenna') return false;
    setMood('surprised', 900);
    const played = playAtom('antennaFlick', {
      force: true,
      params: { speed: 1.08, intensity: 1.05, mirror: 1 },
    });
    animate(
      petSvg,
      [
        { transform: 'translateY(0) scale(1)' },
        { transform: 'translateY(-7px) scale(0.985, 1.02)', offset: 0.34 },
        { transform: 'translateY(0) scale(1.012, 0.988)', offset: 0.7 },
        { transform: 'translateY(0) scale(1)' },
      ],
      520,
      'cubic-bezier(0.2, 0.9, 0.3, 1)'
    );
    return played;
  }

  // 碰手臂：对应侧小幅回摆，全部经 ARM_LIMITS 钳制
  function partTouch(part, side = 'L') {
    if (!partReactionAllowed()) return false;
    if (part !== 'arm') return false;
    const s = side === 'R' ? 'R' : 'L';
    const base = LIB.clampPose(s, stanceData().arms[s]);
    const nudge = LIB.clampArmPose(s, {
      lift: base.lift + (s === 'R' ? -8 : 8),
      fold: base.fold + 5,
      shrug: base.shrug,
    });
    const arm = s === 'L' ? armL : armR;
    const fore = s === 'L' ? forearmL : forearmR;
    const rig = s === 'L' ? shoulderRigL : shoulderRigR;
    const easing = 'cubic-bezier(0.2, 0.9, 0.3, 1)';
    animate(
      arm,
      [
        { transform: armTransform(s, base.lift) },
        { transform: armTransform(s, nudge.lift), offset: 0.32 },
        { transform: armTransform(s, base.lift) },
      ],
      520,
      easing
    );
    animate(
      fore,
      [
        { transform: forearmTransform(s, base.fold) },
        { transform: forearmTransform(s, nudge.fold), offset: 0.32 },
        { transform: forearmTransform(s, base.fold) },
      ],
      520,
      easing
    );
    if (rig) {
      animate(
        rig,
        [
          { transform: `translateY(${(-base.shrug).toFixed(2)}px)` },
          { transform: `translateY(${(-nudge.shrug).toFixed(2)}px)`, offset: 0.32 },
          { transform: `translateY(${(-base.shrug).toFixed(2)}px)` },
        ],
        520,
        easing
      );
    }
    setMood('curious', 700);
    return true;
  }

  // 按住胸口核心：核心灯渐亮 + 面罩切 ring 充能
  function partHold(part, on) {
    if (part !== 'core') return false;
    const next = !!on;
    if (next === state.chargingCore) return next;
    state.chargingCore = next;
    body.classList.toggle('core-charging', next);
    if (next) setMood('focus');
    else if (state.mode !== 'sleep') setMood(defaultMood());
    applyVisorMode();
    return next;
  }

  function cancelStruggle() {
    if (!struggleAnim) return;
    try {
      struggleAnim.cancel();
    } catch {
      /* animation already finished */
    }
    struggleAnim = null;
  }

  // 长按挣扎：害羞委屈的微幅晃动，松手后长舒一口气
  function longpressStart() {
    if (!partReactionAllowed()) return false;
    state.longpress = true;
    cancelActions();
    setMood('shy');
    const stance = stanceData();
    cancelStruggle();
    if (head && typeof head.animate === 'function') {
      try {
        struggleAnim = head.animate(
          [
            {
              transform: `rotate(${(stance.head.tilt - 2).toFixed(2)}deg) translateY(${(stance.head.rise + 1).toFixed(2)}px)`,
            },
            {
              transform: `rotate(${(stance.head.tilt + 3).toFixed(2)}deg) translateY(${(stance.head.rise + 2).toFixed(2)}px)`,
            },
            {
              transform: `rotate(${(stance.head.tilt - 3).toFixed(2)}deg) translateY(${(stance.head.rise + 1).toFixed(2)}px)`,
            },
            {
              transform: `rotate(${(stance.head.tilt + 1.5).toFixed(2)}deg) translateY(${(stance.head.rise + 2).toFixed(2)}px)`,
            },
          ],
          { duration: 460, iterations: Infinity, easing: 'ease-in-out' }
        );
      } catch {
        struggleAnim = null;
      }
    }
    animateAll(eyeBars, [{ transform: 'scaleY(1)' }, { transform: 'scaleY(0.72)' }], 260, 'ease-out');
    return true;
  }

  function longpressEnd() {
    if (!state.longpress) return false;
    state.longpress = false;
    cancelStruggle();
    const stance = stanceData();
    setMood('calm_closed', 900);
    animate(
      petSvg,
      [
        { transform: 'translateY(0) scale(1)' },
        { transform: 'translateY(1px) scale(1.03, 0.97)', offset: 0.18 },
        { transform: 'translateY(-2px) scale(0.985, 1.015)', offset: 0.55 },
        { transform: 'translateY(0) scale(1)' },
      ],
      820,
      'cubic-bezier(0.2, 0.8, 0.3, 1)'
    );
    animate(
      head,
      [
        {
          transform: `rotate(${(stance.head.tilt + 2).toFixed(2)}deg) translateY(${(stance.head.rise + 2).toFixed(2)}px)`,
        },
        {
          transform: `rotate(${(stance.head.tilt - 1).toFixed(2)}deg) translateY(${stance.head.rise.toFixed(2)}px)`,
        },
      ],
      900,
      'ease-out'
    );
    animateAll(
      eyeBars,
      [{ transform: 'scaleY(0.7)' }, { transform: 'scaleY(0.3)', offset: 0.35 }, { transform: 'scaleY(1)' }],
      900,
      'ease-in-out'
    );
    return true;
  }

  // 甩晕：mood-dizzy + 面罩 glyph 晕眩环
  function dizzy(duration = 2000) {
    if(PERF_UP&&(companionPhase||state.speaking||videoPerformanceActive||state.stanceLock))return false;
    if (state.paused || reduceMotion || document.hidden) return false;
    const ms = Number.isFinite(duration) && duration > 0 ? duration : 2000;
    state.dizzyUntil = clock() + ms;
    setMood('dizzy', ms);
    applyVisorMode();
    return true;
  }

  /* ---------------------------------------------------------------
     Pack A · 生活化道具活动

     四套活动共用同一条时间轴：进入 → 循环微动作（敲 / 打 / 扫 / 冒蒸汽）
     → 到点收场回待机。道具层的显隐 100% 由 body.stance-* 决定（CSS 侧
     display:none 默认隐藏），这里只负责"什么时候切姿态、什么时候响一声"。
     任何一步都不碰播放器控制，也不写 memory：木鱼计数由 pet.js 消费
     lumi:pet-woodfish-tap 事件后走 memoryRecord。
  ---------------------------------------------------------------- */

const ACTIVITIES = Array.isArray(LIB.ACTIVITY_STANCES) ? LIB.ACTIVITY_STANCES.slice() : [];
  const ACTIVITY_TICK_MS = 420;
  const ACTIVITY_TAIL_MS = 700;
  const WOODFISH_INTERVAL_MS = 2000;
  const ACTIVITY_DEFAULT_DWELL_MS = 16000;

  let activityTimer = 0;
  let activityToken = 0;
  let activityUntil = 0;
  let lastWoodTapAt = -Infinity;
  let fishTapTimer = 0;

  function sfx(name) {
    try {
      const engine = window.LumiPetSfx && typeof window.LumiPetSfx.defaultSfx === 'function'
        ? window.LumiPetSfx.defaultSfx()
        : null;
      if (engine && typeof engine.play === 'function') engine.play(name);
    } catch {
      /* 声音永远不是主功能：任何异常都静默吞掉 */
    }
  }

  function activityAllowed() {
    if (state.mode === 'sleep' || state.paused || document.hidden || reduceMotion) return false;
    if (state.stanceLock) return false;
    const group = stanceData().group;
    return group === 'idle' || group === 'activity' || group === 'emotion';
  }

  function clearActivityTimer() {
    activityToken += 1;
    if (activityTimer) {
      window.clearTimeout(activityTimer);
      activityTimer = 0;
    }
  }

  function startActivityLoop() {
    clearActivityTimer();
    if (!state.activity) return;
    const token = activityToken;
    activityTimer = window.setTimeout(() => activityTick(token), ACTIVITY_TICK_MS);
  }

  function activityTick(token) {
    activityTimer = 0;
    if (token !== activityToken || !state.activity) return;
    const now = clock();
    if (activityUntil && now >= activityUntil) {
      stopActivity({ reason: 'timeout' });
      return;
    }
    if (!state.paused && !document.hidden && !reduceMotion && state.mode !== 'sleep' &&
        (!PERF_UP || (!companionPhase && !state.speaking && !videoPerformanceActive))) {
      if (state.activity === 'wooden_fish') {
        if (now - lastWoodTapAt >= WOODFISH_INTERVAL_MS - ACTIVITY_TICK_MS / 2) tapWoodenFish({ auto: true });
      }
    }
    activityTimer = window.setTimeout(() => activityTick(token), ACTIVITY_TICK_MS);
  }

  function flashFishTap() {
    if (!propLayer) return;
    const fish = propLayer.querySelector('.prop-wooden-fish');
    if (!fish) return;
    fish.classList.remove('is-tapping');
    // 强制样式失效，连续两下也能重新播放那一次 Q 弹。
    void fish.getBoundingClientRect();
    fish.classList.add('is-tapping');
    window.clearTimeout(fishTapTimer);
    fishTapTimer = window.setTimeout(() => fish.classList.remove('is-tapping'), 300);
  }


  /**
   * 手敲木鱼：手动点击与 2s 自动节拍共用同一条路径。
   * @param {{auto?: boolean}} [options]
   * @returns {{ ok: boolean, count?: number, reason?: string }}
   */
  function tapWoodenFish(options = {}) {
    if (state.activity !== 'wooden_fish') return { ok: false, reason: 'inactive' };
    if (state.paused || document.hidden || state.mode === 'sleep') return { ok: false, reason: 'paused' };
    const now = clock();
    const auto = options.auto === true;
    if (!auto && now - lastWoodTapAt < 160) return { ok: false, reason: 'cooldown' };
    // A tap claims the current prop until its original dwell timer expires.
    // Automatic taps must not convert a director activity into a user action.
    if (!auto && activityUntil > 0) state.stanceLock = true;
    lastWoodTapAt = now;
    state.woodTaps += 1;
    flashFishTap();
    sfx('wooden_fish');
    try {
      window.dispatchEvent(
        new CustomEvent('lumi:pet-woodfish-tap', {
          detail: { count: state.woodTaps, auto, at: Date.now() },
        })
      );
    } catch {
      /* CustomEvent 在极端环境下不可用也不影响动画 */
    }
    return { ok: true, count: state.woodTaps };
  }

  function defaultRestStance() {
    if (state.mode === 'dance') return 'vibe_groove';
    if (state.mode === 'hover') return 'curious_scan';
    return 'calm_float';
  }

  /**
   * 进入 / 切换生活化活动。
   * @param {string} name wooden_fish | charging_sip | stop
   * @param {{auto?: boolean, dwellMs?: number, lockStance?: boolean, force?: boolean}} [options]
   */
  function setActivity(name, options = {}) {
    const id = typeof name === 'string' ? name.trim() : '';
    if (!id || id === 'none' || id === 'stop' || id === 'activity-stop') return stopActivity(options);
    if (!LIB.STANCES[id] || !ACTIVITIES.includes(id)) return false;
    if (state.mode === 'sleep' && !options.force) return false;
    if (reduceMotion && !options.force) return false;
    // 先清计时器但保留旧姿态，避免 applyStance 内部把活动又收一遍。
    clearActivityTimer();
    activityUntil = 0;
    const auto = options.auto === true;
    cancelActions();
    state.activity = id;
    const applied = applyStance(id, { force: true });
    if (!applied) {
      state.activity = null;
      return false;
    }
    if (state.mode === 'sleep') state.mode = 'awake';
    // 木鱼从"进入后 2s"开始自动敲，避免刚坐下就抢一拍；手动点击仍然即时。
    lastWoodTapAt = clock();
    // 显式指令（对话 / 调试栏 / 番茄钟）常驻到喊停；导演自动进入的到点收场。
    activityUntil = auto ? clock() + Math.max(4000, Number(options.dwellMs) || ACTIVITY_DEFAULT_DWELL_MS) : 0;
    state.stanceLock = auto ? state.stanceLock && options.lockStance === true : options.lockStance !== false;
    if (propLayer) propLayer.dataset.prop = id;
    startActivityLoop();
    return true;
  }

  /**
   * 收掉活动，回到待机 / 听歌姿态。
   * @param {{keepStance?: boolean, reason?: string, stance?: string}} [options]
   */
  function stopActivity(options = {}) {
    const had = state.activity;
    clearActivityTimer();
    activityUntil = 0;
    state.activity = null;
    if (propLayer) propLayer.dataset.prop = 'none';
    if (!had) return false;
    if (options.keepStance === true) return true;
    if (state.mode === 'sleep') return true;
    state.stanceLock = false;
    const next = options.stance && LIB.STANCES[options.stance] ? options.stance : defaultRestStance();
    applyStance(next, { force: true });
    if (state.auto && moveIdle()) scheduleDirector(random(1800, 3400));
    return true;
  }

  // ------------------------------------------------------------- matrix rain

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
        cell.textContent = (i * 3 + r * 5) % 2 === 0 ? '0' : '1';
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
    if (state.mode !== 'sleep' || state.paused || document.hidden) return;
    stepMatrixRain(true);
    if (reduceMotion) return;
    // 仅在睡眠且窗口可见时驱动 8 列 01 二进制代码雨，不改 SVG transform 避免整层重排。
    matrixTimer = window.setInterval(() => {
      if (state.mode !== 'sleep' || state.paused || document.hidden) return;
      stepMatrixRain(false);
    }, 150);
  }

  // ------------------------------------------------------------- public state transitions

  function sleep() {
    if(PERF_UP){companionPhase='';body.classList.remove('companion-searching','companion-thinking','companion-listening','companion-executing');}
    state.snapLock = false;
    state.tracking = false;
    state.stanceLock = false;
    state.mode = 'sleep';
    stopActivity({ keepStance: true });
    cancelActions();
    clearIdleTimer();
    stopMatrix();
    applyStance('deep_sleep', { force: true });
    setMood('sleep');
    startMatrix();
  }

  function wake() {
    state.snapLock = false;
    state.stanceLock = false;
    state.mode = 'awake';
    cancelActions();
    stopMatrix();
    applyStance('calm_float', { keepMood: true });
    setMood('surprised', 460);
    playAtom('startup', { force: true });
    resetTierLock();
    if (!state.tracking) scheduleDirector(random(3300, 5200));
  }

  function play() {
    if(PERF_UP&&(companionPhase||state.speaking||videoPerformanceActive||state.stanceLock)){state.mode='dance';return;}
    state.snapLock = false;
    state.stanceLock = false;
    state.mode = 'dance';
    cancelActions();
    stopMatrix();
    applyStance(stanceData().group === 'listen' ? state.stance : 'vibe_groove');
    setMood('focus');
    resetTierLock();
    if (!state.tracking) scheduleDirector(random(2500, 4100));
  }

  function pause() {
    if(PERF_UP&&(companionPhase||state.speaking||videoPerformanceActive||state.stanceLock)){state.mode='awake';return;}
    state.snapLock = false;
    state.stanceLock = false;
    state.mode = 'awake';
    cancelActions();
    stopMatrix();
    applyStance('calm_float', { keepMood: true });
    setMood('idle');
    resetTierLock();
    if (!state.tracking) scheduleDirector(random(3000, 5000));
  }

  function hover() {
    if (PERF_UP && (companionPhase || state.speaking || videoPerformanceActive || state.stanceLock)) return;
    if (state.mode === 'sleep') return;
    state.snapLock = false;
    state.mode = 'hover';
    if (stanceData().group === 'idle') applyStance('curious_scan', { keepMood: true });
    setMood('curious', 2400);
    if (clock() >= state.busyUntil) {
      const decision = director.pickAction({ stance: state.stance, now: clock() });
      if (decision.id) playAtom(decision.id, { params: decision.params });
    }
    scheduleDirector(random(2200, 3900));
  }

  function leave() {
    if (PERF_UP && (companionPhase || state.speaking || videoPerformanceActive || state.stanceLock)) { state.tracking=false; return; }
    state.tracking = false;
    if (state.mode === 'hover') {
      state.mode = 'awake';
      applyStance('calm_float');
      scheduleDirector(random(3000, 5000));
    } else if (state.mode === 'dance') {
      setMood(defaultMood());
      scheduleDirector(random(2200, 3900));
    } else if (state.mode === 'awake') {
      setMood(defaultMood());
      scheduleDirector(random(3000, 5000));
    }
  }

  // Cursor resting on Lumi: hold a steady pose and let the renderer's
  // head-look variables do all the movement. No idle gestures, no sway.
  function track() {
    if (PERF_UP && (companionPhase || state.speaking || videoPerformanceActive || state.stanceLock)) return;
    if (state.mode === 'sleep') return;
    state.tracking = true;
    state.snapLock = false;
    cancelActions();
    clearIdleTimer();
    setMood('curious');
  }

  function interact() {
    if(PERF_UP&&(companionPhase||state.speaking||videoPerformanceActive||state.stanceLock))return;
    const now = clock();
    if (now < state.overheatUntil) {
      // 过热冷却期间继续戳只得到闹别扭反馈，不打断 overheat_poke 剧场。
      setMood('sulky', 900);
      return;
    }
    state.pokeTimes = state.pokeTimes.filter((at) => now - at < 3500);
    state.pokeTimes.push(now);
    if (state.pokeTimes.length >= 5) {
      state.pokeTimes = [];
      state.overheatUntil = now + 14000;
      const played = playSequence('overheat_poke', { force: true });
      if (played) {
        state.mode = state.mode === 'sleep' ? 'awake' : state.mode;
        return;
      }
    }
    if (!moveIdle()) {
      setMood('happy', 650);
      return;
    }
    const decision = director.choose({
      stance: state.stance,
      now,
      restChance: 0,
      allowSequences: false,
      sequenceChance: 0,
    });
    if (decision.stance && LIB.STANCES[decision.stance]) applyStance(decision.stance);
    if (decision.id) playAtom(decision.id, { params: decision.params, force: true });
    scheduleDirector(random(2600, 4300));
  }

  function beatArm(side, strength) {
    const stance = stanceData();
    const base = LIB.clampPose(side, stance.arms[side]);
    const peak = LIB.clampArmPose(side, {
      lift: base.lift + 70 + strength * 14,
      fold: base.fold - 80,
      shrug: base.shrug + 2,
    });
    const settle = LIB.clampArmPose(side, {
      lift: base.lift + 52,
      fold: base.fold - 62,
      shrug: base.shrug + 1,
    });
    const targetArm = side === 'L' ? armL : armR;
    const targetForearm = side === 'L' ? forearmL : forearmR;
    const targetRig = side === 'L' ? shoulderRigL : shoulderRigR;
    animate(
      targetArm,
      [
        { transform: armTransform(side, base.lift) },
        { transform: armTransform(side, peak.lift), offset: 0.34 },
        { transform: armTransform(side, settle.lift), offset: 0.62 },
        { transform: armTransform(side, base.lift) },
      ],
      380,
      'cubic-bezier(0.2, 0.9, 0.25, 1)'
    );
    animate(
      targetForearm,
      [
        { transform: forearmTransform(side, base.fold) },
        { transform: forearmTransform(side, peak.fold), offset: 0.34 },
        { transform: forearmTransform(side, settle.fold), offset: 0.62 },
        { transform: forearmTransform(side, base.fold) },
      ],
      380,
      'cubic-bezier(0.2, 0.9, 0.25, 1)'
    );
    if (targetRig) {
      animate(
        targetRig,
        [
          { transform: `translateY(${-base.shrug}px)` },
          { transform: `translateY(${-peak.shrug}px)`, offset: 0.34 },
          { transform: `translateY(${-settle.shrug}px)`, offset: 0.62 },
          { transform: `translateY(${-base.shrug}px)` },
        ],
        380,
        'cubic-bezier(0.2, 0.9, 0.25, 1)'
      );
    }
  }

  function beat(strength = 0.6, meta = null) {
    if (state.mode !== 'dance' || state.paused || document.hidden ||
        (PERF_UP && (companionPhase || state.speaking || videoPerformanceActive || state.stanceLock))) return;
    // 先按稳定分档切 vibe_*（内置 4000ms 防抖），再渲染色一次节拍。
    if (meta && meta.tier) applyTier(meta.tier);
    beatCount += 1;
    pulseExpression('focus', strength);
    pulseVisorEq(strength);
    if (beatCount % 8 === 0) {
      setMood(choice(['happy', 'surprised']), 340);
    }
    if (strength > 0.5 && clock() - lastRaiseAt > 340 && !reduceMotion) {
      lastRaiseAt = clock();
      const side = lastRaiseSide === 'L' ? 'R' : 'L';
      lastRaiseSide = side;
      beatArm(side, strength);
      animate(
        petSvg,
        [
          { transform: 'translateY(0) scale(1)' },
          { transform: 'translateY(2px) scale(1.02, 0.98)', offset: 0.2 },
          { transform: `translateY(-${8 + strength * 5}px) scale(0.99, 1.01)`, offset: 0.42 },
          { transform: 'translateY(0) scale(1)' },
        ],
        360,
        'cubic-bezier(0.2, 0.85, 0.3, 1)'
      );
      setMood(choice(['happy', 'proud']), 320);
    }
    if (!state.tracking && clock() - lastBeatAccentAt > 1800 && strength > 0.58) {
      lastBeatAccentAt = clock();
      const stance = stanceData();
      animate(
        head,
        [
          { transform: `rotate(${stance.head.tilt}deg) translateY(${stance.head.rise}px)` },
          {
            transform: `rotate(${stance.head.tilt + (strength > 0.8 ? -4 : 3)}deg) translateY(${
              stance.head.rise + (strength > 0.8 ? 2 : -1)
            }px)`,
            offset: 0.34,
          },
          { transform: `rotate(${stance.head.tilt}deg) translateY(${stance.head.rise}px)` },
        ],
        440,
        'ease-out'
      );
    }
  }

  function pulseExpression(name, strength = 0.6) {
    if (!eyeBars.length || state.paused || reduceMotion) return;
    const magnitude = 0.68 + Math.min(1, strength) * 0.2;
    animateAll(
      eyeBars,
      [{ transform: 'scaleY(1)' }, { transform: `scaleY(${magnitude.toFixed(2)})`, offset: 0.42 }, { transform: 'scaleY(1)' }],
      220,
      'ease-out'
    );
    if (strength > 0.55) {
      const stance = stanceData();
      animate(
        antenna,
        [
          { transform: `rotate(${stance.antenna.tilt}deg)` },
          { transform: `rotate(${(stance.antenna.tilt + strength * 8).toFixed(1)}deg)`, offset: 0.42 },
          { transform: `rotate(${stance.antenna.tilt}deg)` },
        ],
        310,
        'ease-out'
      );
    }
  }

  function pauseAll() {
    state.paused = true;
    body.classList.add('motion-paused');
    clearActivityTimer();
    cancelActions();
    clearIdleTimer();
    stopMatrix();
    applyVisorMode();
    window.clearTimeout(moodTimer);
  }

  function resume() {
    state.paused = false;
    body.classList.remove('motion-paused');
    setMood(defaultMood());
    if (state.mode === 'sleep') startMatrix();
    if (state.activity) startActivityLoop();
    if (moveIdle()) scheduleDirector(random(700, 1500));
  }

  function snapshot(name) {
    state.snapLock = true;
    state.auto = false;
    stopActivity({ keepStance: true });
    cancelActions();
    clearIdleTimer();
    stopMatrix();
    if (name === 'sleep') {
      state.mode = 'sleep';
      applyStance('deep_sleep', { force: true, keepMood: true });
      setMood('sleep');
      refreshMatrix();
    } else if (name === 'dance') {
      state.mode = 'dance';
      applyStance('vibe_hype', { force: true, keepMood: true });
      setMood('focus');
      // 静态验收：面罩 eq 直接定格一组好看的柱子（无动画、无滤镜）
      applyVisorMode();
      setEqBars(0.86);
    } else {
      state.mode = name === 'wake' ? 'hover' : state.mode;
      applyStance('calm_float', { force: true, keepMood: true });
      setMood(name === 'wake' ? 'curious' : defaultMood());
    }
  }

  // ------------------------------------------------------------- public API

  function setStance(id, options = {}) {
    if (!LIB.STANCES[id]) return null;
    // 调试栏手动锁姿：自动分档/导演都不再覆盖，直到恢复自动调度或切歌。
    state.stanceLock = options.lockStance === false ? false : true;
    if (options.force) {
      cancelActions();
      if (state.mode === 'sleep' && id !== 'deep_sleep') state.mode = 'awake';
    }
    if (state.mode === 'sleep' && !options.force) return null;
    const applied = applyStance(id);
    // 解锁（例如专注结束恢复常态）后重新把空闲导演接回来。
    if (options.lockStance === false && state.auto && moveIdle()) {
      scheduleDirector(random(1200, 2400));
    }
    return applied;
  }

  function setArmTestPose(pose) {
    if (!pose) return null;
    const preset = typeof pose === 'string' ? LIB.ARM_PRESETS[pose] : pose;
    if (!preset) return null;
    cancelActions();
    const current = currentArmPose();
    const request = {
      L: { ...current.L },
      R: { ...current.R },
    };
    for (const side of ['L', 'R']) {
      if (preset[side]) Object.assign(request[side], preset[side]);
    }
    return applyArmPose(request);
  }

  function setDirectorAuto(value) {
    state.auto = !!value;
    director.setAuto(state.auto);
    if (state.auto) {
      state.stanceLock = false;
      resetTierLock();
      scheduleDirector(random(1200, 2400));
    } else {
      clearIdleTimer();
    }
    return state.auto;
  }

  function listCatalog() {
    return {
      version: LIB.VERSION,
      stances: LIB.STANCE_IDS.map((id) => ({
        id,
        label: LIB.STANCES[id].label,
        group: LIB.STANCES[id].group,
        mood: LIB.STANCES[id].mood,
      })),
      moods: LIB.MOODS.map((id) => ({ id, label: LIB.MOOD_LABELS[id] || id })),
      tracks: Object.keys(LIB.TRACKS).map((id) => ({
        id,
        label: LIB.TRACKS[id].label,
        channels: LIB.TRACKS[id].channels,
      })),
      sequences: LIB.SEQUENCE_IDS.map((id) => ({
        id,
        label: LIB.SEQUENCES[id].label,
        duration: LIB.SEQUENCES[id].duration,
      })),
      atoms: LIB.ATOM_IDS.map((id) => ({
        id,
        label: LIB.ATOMS[id].label,
        duration: LIB.ATOMS[id].duration,
      })),
      atomLabels: LIB.ATOM_LABELS.slice(),
      armLimits: LIB.ARM_LIMITS,
      armPresets: Object.keys(LIB.ARM_PRESETS).map((id) => ({
        id,
        label: LIB.ARM_PRESETS[id].label,
        L: { ...LIB.ARM_PRESETS[id].L },
        R: { ...LIB.ARM_PRESETS[id].R },
      })),
      activities: ACTIVITIES.map((id) => ({
        id,
        label: (LIB.ACTIVITY_LABELS && LIB.ACTIVITY_LABELS[id]) || LIB.STANCES[id].label,
        prop: (LIB.ACTIVITY_PROPS && LIB.ACTIVITY_PROPS[id]) || '',
      })),
    };
  }

  function getDebugState() {
    const computedL = readComputedArmPose('L');
    const computedR = readComputedArmPose('R');
    const armPose =
      computedL && computedR
        ? { L: { ...computedL }, R: { ...computedR } }
        : currentArmPose();
    return {
      preview: isPreview,
      stance: state.stance,
      stanceLabel: stanceData().label,
      mood: state.mood,
      mode: state.mode,
      atom: state.atom,
      sequence: state.sequence,
      busy: clock() < state.busyUntil,
      auto: state.auto,
      paused: state.paused,
      tracking: state.tracking,
      armPose,
      armLimits: LIB.ARM_LIMITS,
      history: director.getHistory(5),
      directorStance: director.getState().stance,
      visorMode: effectiveVisorMode(),
      visorOverride: state.visorMode,
      focusRingFlashing: !!(visorDisplay && visorDisplay.classList.contains('focus-ring-flash')),
      speaking: state.speaking,
      chargingCore: state.chargingCore,
      stanceLock: state.stanceLock,
      tier: tierDebouncer ? tierDebouncer.appliedTier : null,
      dizzy: clock() < state.dizzyUntil,
      activity: state.activity,
      activityUntil,
      woodenFishTaps: state.woodTaps,
      prop: propLayer ? propLayer.dataset.prop || 'none' : 'none',
    };
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      body.classList.add('motion-hidden');
      pauseAll();
    } else {
      body.classList.remove('motion-hidden');
      resume();
    }
  });

  /* ---------------------------------------------------------------
     Phase 7 · 跟唱律动

     桌面歌词每推进一行，主进程会转发给桌宠。这里给一次"轻柔跟唱"：
     点头 + 面罩声波轻推，绝不打断正在播放的 Sequence / 原子动作。
     守卫全部收在这里，渲染层只管调用，避免两处条件漂移。
  ---------------------------------------------------------------- */

  const SING_ALONG = Object.freeze({ minGapMs: 1100, intensity: 0.55, speed: 1.15, visorStrength: 0.62 });

  let lastSingAlongAt = 0;

  /**
   * @param {object} [options] { minGapMs, intensity, speed, force }
   * @returns {boolean} 是否真的做了一次跟唱
   */
  function singAlong(options = {}) {
    if(PERF_UP&&(companionPhase||state.speaking||videoPerformanceActive||state.stanceLock))return false;
    if (reduceMotion) return false;
    if (state.paused || document.hidden) return false;
    // 剧场（Sequence）进行中绝不插队，避免把多步表演打断成半截。
    if (state.sequence) return false;
    // 只在听歌态（vibe_chill / vibe_groove / vibe_hype）跟唱；睡眠、专注、待机不动。
    if ((state.stance || '').indexOf('vibe_') !== 0) return false;
    if (clock() < state.busyUntil) return false;
    const gap = Number.isFinite(options.minGapMs) ? Math.max(0, options.minGapMs) : SING_ALONG.minGapMs;
    if (lastSingAlongAt && clock() - lastSingAlongAt < gap) return false;

    const played = playAtom('quickNod', {
      params: {
        intensity: Number.isFinite(options.intensity) ? options.intensity : SING_ALONG.intensity,
        speed: Number.isFinite(options.speed) ? options.speed : SING_ALONG.speed,
      },
      force: !!options.force,
    });
    if (!played) return false;
    lastSingAlongAt = clock();
    // 面罩 eq 只在听歌态会自动进入，这里顺手推一下电平，形成"唱到这一句"的视觉。
    pulseVisorEq(Number.isFinite(options.visorStrength) ? options.visorStrength : SING_ALONG.visorStrength);
    return true;
  }

  // ------------------------------------------------------------- Phase 8 · 对话阶段演出
  //
  // 主进程在联网搜索 / 思考 / 完成时推 pet:companion-phase：
  //  - searching：curious_scan + 面罩 radar 扫描线，直观看到“正在全网查资料”
  //  - thinking ：mood-thinking + 胸口核心轻脉动（CSS 负责脉动）
  //  - done     ：恢复当前模式默认姿态与面罩，交回导演
  // Phase state is initialized before any scheduler can run.

  function allowsAutomaticVideo(kind) {
    if (!state.activity) return true;
    if (state.stanceLock) return false;
    if (state.activity === 'charging_sip') return true;
    // Only the idle director assigns a deadline. Explicit actions are untimed.
    return state.activity === 'wooden_fish' && activityUntil > 0 &&
      ['music-start', 'focus-complete', 'plan-complete'].includes(kind);
  }

  function setVideoPerformanceActive(on, kind) {
    const next=!!on;
    if(next===videoPerformanceActive)return next;
    videoPerformanceActive=next;
    if(next){
      // Commit the handoff only after a frame is playing. A blocked, cancelled
      // or failed video must leave the idle activity untouched.
      if (state.activity === 'wooden_fish' && allowsAutomaticVideo(kind)) stopActivity();
      clearIdleTimer();cancelActions();clearActivityTimer();
    }
    else {
      if(companionPhase&&!state.stanceLock&&!state.activity&&!state.paused&&!document.hidden){
        const pending=companionPhase;companionPhase='';setCompanionPhase(pending);
      }
      if(state.activity&&!state.paused&&!document.hidden)startActivityLoop();
      if(moveIdle()&&!state.stanceLock&&!state.activity){applyStance(defaultRestStance(),{keepMood:true});setMood(defaultMood());scheduleDirector(1800);}
    }
    return next;
  }

  function setCompanionPhase(phase) {
    if(PERF_UP){
      const raw=typeof phase==='string'?phase.trim().toLowerCase():'';
      const id=Object.prototype.hasOwnProperty.call(PHASE_MOODS,raw)?raw:'';
      if(id===companionPhase)return true;
      companionPhase=id;
      body.classList.remove('companion-searching','companion-thinking','companion-listening','companion-executing');
      if(id)body.classList.add('companion-'+id);
      clearIdleTimer();
      if(state.stanceLock||state.activity||state.paused||state.snapLock||document.hidden||videoPerformanceActive){
        // Focus, user-selected props, explicit pause and a hidden pet retain their ownership.
        if(!id)setVisorMode('auto');
        if(!id&&moveIdle())scheduleDirector(1800);
        return true;
      }
      cancelActions();clearActivityTimer();
      if(!id){
        setVisorMode('auto');
        if(state.mode!=='sleep'){applyStance(defaultRestStance(),{keepMood:true});setMood(defaultMood());}
        if(moveIdle())scheduleDirector(1400);
        return true;
      }
      if(state.mode==='sleep'){state.mode='awake';stopMatrix();}
      const stance=id==='searching'?'curious_scan':'focus_quiet';
      applyStance(stance,{force:true,keepMood:true});
      setMood(PHASE_MOODS[id]);
      setVisorMode(id==='searching'?'radar':'auto');
      const entry={listening:'listenTilt',thinking:'ponder',searching:'lookAround',executing:'quickNod'}[id];
      // Actual phase transitions, never repeatedly replay a gesture for streaming updates.
      if(!reduceMotion&&!speakingOwners.has('audio')){
        playAtom(entry,{force:true,params:{speed:1,intensity:.85,mirror:1}});
        setMood(PHASE_MOODS[id]);
      }
      return true;
    }
    const id = typeof phase === 'string' ? phase.trim().toLowerCase() : '';
    body.classList.remove('companion-searching', 'companion-thinking', 'companion-listening', 'companion-executing');
    // 专注、手动活动和进行中的小剧场保留原姿态，只提示对话阶段。
    if (state.stanceLock || state.activity || state.sequence) {
      companionPhase = ['searching','thinking','listening','executing'].includes(id) ? id : '';
      if (companionPhase) body.classList.add('companion-' + companionPhase);
      else setVisorMode('auto');
      return true;
    }
    if (id === 'listening') {
      if (state.mode === 'sleep') state.mode = 'awake';
      body.classList.add('companion-listening');
      applyStance('focus_quiet', { force: true, keepMood: true });
      setMood('listen');
      setVisorMode('auto');
      companionPhase = 'listening';
      return true;
    }
    if (id === 'searching') {
      if (state.mode === 'sleep') state.mode = 'awake';
      state.visorMode = 'radar';
      body.classList.add('companion-searching');
      applyStance('curious_scan', { force: true, keepMood: true });
      setMood('curious');
      setVisorMode('radar');
      companionPhase = 'searching';
      return true;
    }
    if (id === 'executing') {
      if (state.mode === 'sleep') state.mode = 'awake';
      body.classList.add('companion-executing');
      applyStance('curious_scan', { force: true, keepMood: true });
      setMood('curious');
      setVisorMode('radar');
      companionPhase = 'executing';
      return true;
    }
    if (id === 'thinking') {
      if (state.mode === 'sleep') state.mode = 'awake';
      body.classList.add('companion-thinking');
      applyStance('focus_quiet', { force: true, keepMood: true });
      setMood('thinking');
      setVisorMode('auto');
      companionPhase = 'thinking';
      return true;
    }
    // done / 其他未知阶段：回到默认态，不打断正在进行的活动或剧场。
    companionPhase = '';
    setVisorMode('auto');
    if (!state.activity && !state.sequence && state.mode !== 'sleep') {
      applyStance(defaultRestStance(), { keepMood: true });
      setMood(defaultMood());
    }
    return true;
  }

  window.lumiMotion = {
    // legacy API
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
    // v1 API
    setStance,
    playSequence,
    playAtom,
    setArmTestPose,
    setDirectorAuto,
    getDebugState,
    listCatalog,
    // Phase 2 API（Phase 3 台词/气泡系统可直接复用）
    setVisorMode,
    flashFocusRing,
    setSpeaking,
    setMood,
    pulseVisor: pulseVisorEq,
    partPet,
    partPoke,
    partTouch,
    partHold,
    longpressStart,
    longpressEnd,
    dizzy,
    // Phase 7：桌面歌词逐行跟唱
    singAlong,
    // Phase 8：对话 searching / thinking / done 阶段演出
    setCompanionPhase,
    allowsAutomaticVideo,
    setVideoPerformanceActive,
    getCompanionPhase() {
      return { phase: companionPhase, stance: state.stance, visor: visorDisplay ? visorDisplay.dataset.mode : 'off' };
    },
    // Pack A：生活化活动与手敲木鱼
    setActivity,
    stopActivity,
    tapWoodenFish,
    getActivity() {
      return {
        activity: state.activity,
        until: activityUntil,
        taps: state.woodTaps,
        stance: state.stance,
      };
    },
  };

  applyStance('calm_float', { keepMood: true });
  setMood('sleep');
  startMatrix();
})();
