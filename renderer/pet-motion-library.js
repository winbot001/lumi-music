'use strict';

/* ---------------------------------------------------------------
   Lumi · declarative motion library (v1)

   纯数据 + 纯函数，不碰 DOM，浏览器与 Node 单测共用：
   - 16 个 visor mood（保留原有 10 个，新增 6 个）
   - 5 条正交部件轨道
   - 16 个宏观持续姿态 Stance（v1 的 12 个 + Pack A 的 4 套生活化活动姿态）
   - 10 组多步小剧场 Sequence（3~8 秒声明式时间线）
   - 28 个原子动作 Atom（声明式关键帧 + 主标签 + 参数范围）
   - ARM_LIMITS 角度范围 + 几何安全包络（肩/肘/手三段胶囊体）
---------------------------------------------------------------*/

(function (root, factory) {
  const library = factory();
  if (typeof module === 'object' && module.exports) module.exports = library;
  if (root) root.LumiMotionLibrary = library;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  // ------------------------------------------------------------- moods

  const MOODS = [
    // 原有 10 个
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
    // v1 新增 6 个
    'drowsy',
    'shy',
    'sulky',
    'starry',
    'dizzy',
    'calm_closed',
  ];

  const MOOD_LABELS = {
    idle: '平静',
    curious: '好奇',
    happy: '开心',
    surprised: '惊讶',
    focus: '专注',
    listen: '聆听',
    thinking: '思考',
    wink: '眨眼',
    proud: '得意',
    sleep: '深睡',
    drowsy: '犯困',
    shy: '害羞',
    sulky: '闹别扭',
    starry: '星星眼',
    dizzy: '晕眩',
    calm_closed: '闭眼平静',
  };

  // ------------------------------------------------------------- tracks

  const TRACKS = {
    head: {
      id: 'head',
      label: '头颈',
      targets: ['#head', '#headLook', '#neck'],
      channels: ['tilt', 'rise', 'turn'],
    },
    eyes: {
      id: 'eyes',
      label: '眼神表情',
      targets: ['.eyes', '.eye-bar', '.eye-core', '.expression-lights'],
      channels: ['x', 'y', 'mood', 'scaleY'],
      moods: MOODS,
    },
    antenna: {
      id: 'antenna',
      label: '天线与耳灯',
      targets: ['#antenna', '.side-light'],
      channels: ['tilt', 'scaleY'],
    },
    core: {
      id: 'core',
      label: '胸口核心与悬浮底座',
      targets: ['.core-light', '.core-ring', '.core-halo', '.base-core', '.base-glare', '.core-tint', '.base-tint'],
      channels: ['temperature', 'glow', 'lift'],
      temperatures: ['cyan', 'warm', 'amber', 'violet', 'coral'],
    },
    arms: {
      id: 'arms',
      label: '肩臂协同',
      targets: ['#shoulderRigL', '#shoulderRigR', '#armL', '#armR', '#forearmL', '#forearmR'],
      channels: ['lift', 'fold', 'shrug'],
      limits: 'ARM_LIMITS',
    },
  };

  const CORE_TEMPERATURES = {
    // 青蓝待机 / 暖金开心 / 琥珀专注 / 淡紫深夜 / 珊瑚红闹别扭
    cyan: { tint: '#56E6EC', accent: '#8FFBFF', label: '青蓝待机' },
    warm: { tint: '#FFD27A', accent: '#FFF0C0', label: '暖金开心' },
    amber: { tint: '#FFB35C', accent: '#FFE0A6', label: '琥珀专注' },
    violet: { tint: '#B8A8FF', accent: '#E2DBFF', label: '淡紫深夜' },
    coral: { tint: '#FF7A6B', accent: '#FFC0B6', label: '珊瑚红闹别扭' },
  };

  // ------------------------------------------------------------- arm limits

  const ARM_LIMITS = {
    upper: { min: -12, max: 120, unit: 'deg', label: '上臂举升/外展' },
    forearm: { min: -95, max: 118, unit: 'deg', label: '前臂内折' },
    shrug: { min: -1, max: 10, unit: 'px', label: '耸肩位移' },
    mirror: [-1, 1],
    speed: [0.85, 1.15],
    intensity: [0.75, 1.25],
    rest: { lift: 0, fold: 6, shrug: 0 },
    // 手臂笔画/手掌的安全半径（含 1px 余量）
    radius: { upper: 6.4, forearm: 5.6, hand: 10.5, joint: 6.6 },
    viewBox: { width: 280, height: 300, padding: 4 },
  };

  const ARM_GEOMETRY = {
    L: {
      shoulder: { x: 88, y: 179 },
      upper: { x: -9, y: 35 },
      forearm: { x: 0, y: 20 },
      hand: { x: 0, y: 23.5 },
    },
    R: {
      shoulder: { x: 192, y: 179 },
      upper: { x: 9, y: 35 },
      forearm: { x: 0, y: 20 },
      hand: { x: 0, y: 23.5 },
    },
  };

  // #body 外壳的外轮廓（与 pet.html 中 path 的锚点一致，含 1px 内缩）
  const BODY_OUTLINE = [
    { x: 104, y: 159 },
    { x: 176, y: 159 },
    { x: 186, y: 214 },
    { x: 168, y: 241 },
    { x: 112, y: 241 },
    { x: 94, y: 214 },
  ];

  function roundedRectPolygon(x, y, width, height, radius, segments = 12) {
    const points = [];
    const corners = [
      { cx: x + width - radius, cy: y + radius, start: -90 },
      { cx: x + width - radius, cy: y + height - radius, start: 0 },
      { cx: x + radius, cy: y + height - radius, start: 90 },
      { cx: x + radius, cy: y + radius, start: 180 },
    ];
    for (const corner of corners) {
      for (let i = 0; i <= segments; i += 1) {
        const angle = toRad(corner.start + (90 * i) / segments);
        points.push({ x: corner.cx + Math.cos(angle) * radius, y: corner.cy + Math.sin(angle) * radius });
      }
    }
    return points;
  }

  // 头部外壳按真实 rx=35 圆角矩形采样，避免用粗矩形把肩关节附近误判成碰撞。
  const HEAD_OUTLINE = roundedRectPolygon(69, 55, 142, 103, 35, 12);
  // 耳罩真实范围 x=60..73 / x=207..220，外扩 6px 吸收头部旋转余量。
  const EAR_ZONES = [
    { x1: 54, y1: 84, x2: 79, y2: 136, label: 'ear-left' },
    { x1: 201, y1: 84, x2: 226, y2: 136, label: 'ear-right' },
  ];
  const HEAD_ZONES = EAR_ZONES;

  function clamp(value, min, max) {
    const v = Number(value);
    if (!Number.isFinite(v)) return min;
    return Math.min(max, Math.max(min, v));
  }

  function clampAngle(joint, value) {
    const spec = ARM_LIMITS[joint];
    if (!spec) throw new Error('unknown arm joint: ' + joint);
    return clamp(value, spec.min, spec.max);
  }

  function clampPose(side, pose = {}) {
    const rest = ARM_LIMITS.rest;
    return {
      lift: clamp(pose.lift == null ? rest.lift : pose.lift, ARM_LIMITS.upper.min, ARM_LIMITS.upper.max),
      fold: clamp(pose.fold == null ? rest.fold : pose.fold, ARM_LIMITS.forearm.min, ARM_LIMITS.forearm.max),
      shrug: clamp(pose.shrug == null ? rest.shrug : pose.shrug, ARM_LIMITS.shrug.min, ARM_LIMITS.shrug.max),
      side: side === 'R' ? 'R' : 'L',
    };
  }

  function toRad(deg) {
    return (deg * Math.PI) / 180;
  }

  function rotateVector(vector, deg) {
    const c = Math.cos(toRad(deg));
    const s = Math.sin(toRad(deg));
    return { x: vector.x * c - vector.y * s, y: vector.x * s + vector.y * c };
  }

  function addPoint(a, b) {
    return { x: a.x + b.x, y: a.y + b.y };
  }

  // 肩关节旋转 lift（正=向外抬起）+ 肘关节 fold（正=向躯干/脸侧内折）
  function armPosePoints(side, pose) {
    const geo = ARM_GEOMETRY[side === 'R' ? 'R' : 'L'];
    const p = clampPose(side, pose);
    const shoulder = { x: geo.shoulder.x, y: geo.shoulder.y - p.shrug };
    const upperDeg = side === 'R' ? -p.lift : p.lift;
    const elbow = addPoint(shoulder, rotateVector(geo.upper, upperDeg));
    const foreDeg = (side === 'R' ? 1 : -1) * p.fold;
    const world = upperDeg + foreDeg;
    const wrist = addPoint(elbow, rotateVector(geo.forearm, world));
    const hand = addPoint(elbow, rotateVector(geo.hand, world));
    return { shoulder, elbow, wrist, hand, upperDeg, foreDeg, world };
  }

  function pointInPolygon(point, polygon) {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
      const a = polygon[i];
      const b = polygon[j];
      const intersect =
        a.y > point.y !== b.y > point.y &&
        point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y || 1e-9) + a.x;
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function distancePointSegment(point, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 1e-9) return Math.hypot(point.x - a.x, point.y - a.y);
    let t = ((point.x - a.x) * dx + (point.y - a.y) * dy) / lenSq;
    t = clamp(t, 0, 1);
    return Math.hypot(point.x - (a.x + dx * t), point.y - (a.y + dy * t));
  }

  function distancePointPolygon(point, polygon) {
    let best = Infinity;
    for (let i = 0; i < polygon.length; i += 1) {
      best = Math.min(best, distancePointSegment(point, polygon[i], polygon[(i + 1) % polygon.length]));
    }
    return best;
  }

  function distancePointRect(point, rect) {
    const dx = Math.max(rect.x1 - point.x, 0, point.x - rect.x2);
    const dy = Math.max(rect.y1 - point.y, 0, point.y - rect.y2);
    return Math.hypot(dx, dy);
  }

  function segmentPoints(a, b, step = 2) {
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const count = Math.max(2, Math.ceil(length / step) + 1);
    const points = [];
    for (let i = 0; i < count; i += 1) {
      const t = i / (count - 1);
      points.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
    return points;
  }

  function circleHitsBody(point, radius) {
    if (pointInPolygon(point, BODY_OUTLINE)) return true;
    return distancePointPolygon(point, BODY_OUTLINE) < radius;
  }

  function circleHitsHead(point, radius) {
    if (pointInPolygon(point, HEAD_OUTLINE)) return true;
    if (distancePointPolygon(point, HEAD_OUTLINE) < radius + 3) return true;
    return HEAD_ZONES.some((zone) => distancePointRect(point, zone) < radius + 3);
  }

  function circleInsideViewBox(point, radius) {
    const pad = ARM_LIMITS.viewBox.padding;
    return (
      point.x - radius >= pad &&
      point.y - radius >= pad &&
      point.x + radius <= ARM_LIMITS.viewBox.width - pad &&
      point.y + radius <= ARM_LIMITS.viewBox.height - pad
    );
  }

  // 纯几何安全包络：上臂、前臂、手/关节任何采样点都不得切进躯干、头部/耳罩或飞出 viewBox。
  function isArmPoseSafe(side, pose) {
    const s = side === 'R' ? 'R' : 'L';
    const p = clampPose(s, pose);
    const pts = armPosePoints(s, p);
    const radii = ARM_LIMITS.radius;
    const checks = [
      { a: pts.shoulder, b: pts.elbow, radius: radii.upper },
      { a: pts.elbow, b: pts.wrist, radius: radii.forearm },
    ];
    for (const check of checks) {
      for (const sample of segmentPoints(check.a, check.b, 1.5)) {
        if (circleHitsBody(sample, check.radius)) return false;
        if (circleHitsHead(sample, check.radius)) return false;
        if (!circleInsideViewBox(sample, check.radius)) return false;
      }
    }
    if (circleHitsBody(pts.hand, radii.hand)) return false;
    if (circleHitsHead(pts.hand, radii.hand)) return false;
    if (!circleInsideViewBox(pts.hand, radii.hand)) return false;
    if (circleHitsBody(pts.elbow, radii.joint)) return false;
    if (circleHitsHead(pts.elbow, radii.joint)) return false;
    return true;
  }

  // 先把各关节钳到 ARM_LIMITS，再沿 rest→pose 的缩放轴二分搜索最近的安全姿态。
  // 返回值的 lift/fold/shrug 一定位于 ARM_LIMITS 内，且 isArmPoseSafe() 为 true。
  function clampArmPose(side, pose = {}) {
    const s = side === 'R' ? 'R' : 'L';
    const target = clampPose(s, pose);
    if (isArmPoseSafe(s, target)) {
      return { ...target, adjusted: false };
    }
    let lo = 0;
    let hi = 1;
    let best = { ...ARM_LIMITS.rest, side: s };
    for (let i = 0; i < 26; i += 1) {
      const t = (lo + hi) / 2;
      const candidate = clampPose(s, {
        lift: target.lift * t,
        fold: target.fold * t,
        shrug: target.shrug * t,
      });
      if (isArmPoseSafe(s, candidate)) {
        lo = t;
        best = candidate;
      } else {
        hi = t;
      }
    }
    return { ...best, adjusted: true };
  }

  function armPoseToCSS(side, pose) {
    const p = clampPose(side, pose);
    return {
      // 肩甲 + 上臂根部一起做耸肩位移；手臂本身只做绕肩关节的纯旋转。
      rig: 'translateY(' + (-p.shrug).toFixed(2) + 'px)',
      arm: 'rotate(' + ((side === 'R' ? -p.lift : p.lift)).toFixed(2) + 'deg)',
      forearm: 'rotate(' + ((side === 'R' ? p.fold : -p.fold)).toFixed(2) + 'deg)',
      pose: p,
    };
  }

  const ARM_PRESETS = {
    max_raise: {
      label: '最大举臂',
      L: { lift: 118, fold: -6, shrug: 4 },
      R: { lift: 118, fold: -6, shrug: 4 },
    },
    max_abduct: {
      label: '最大外展',
      L: { lift: 90, fold: 0, shrug: 2 },
      R: { lift: 90, fold: 0, shrug: 2 },
    },
    max_shrug: {
      label: '最大耸肩',
      L: { lift: 14, fold: 8, shrug: 10 },
      R: { lift: 14, fold: 8, shrug: 10 },
    },
    forearm_fold: {
      label: '前臂内折',
      L: { lift: 72, fold: 96, shrug: 2 },
      R: { lift: 72, fold: 96, shrug: 2 },
    },
    cheer_both: {
      label: '双臂欢呼',
      L: { lift: 108, fold: -30, shrug: 5 },
      R: { lift: 108, fold: -30, shrug: 5 },
    },
    wave_side: {
      label: '单臂挥手',
      L: { lift: 4, fold: 8, shrug: 0 },
      R: { lift: 98, fold: -55, shrug: 2 },
    },
    shy_guard: {
      label: '害羞护脸',
      L: { lift: 78, fold: 105, shrug: 3 },
      R: { lift: 76, fold: 100, shrug: 3 },
    },
    beat_raise: {
      label: '节拍举手',
      L: { lift: 100, fold: -55, shrug: 3 },
      R: { lift: 8, fold: 8, shrug: 0 },
    },
  };

  // ------------------------------------------------------------- stance data

  const STANCE_IDS = [
    'calm_float',
    'daydream',
    'curious_scan',
    'bored_slump',
    'drowsy',
    'deep_sleep',
    'vibe_chill',
    'vibe_groove',
    'vibe_hype',
    'shy_peek',
    'sulky',
    'focus_quiet',
    // Pack A · 生活化道具活动（group=activity，只在待机/休息期按需进入）
    'wooden_fish',
    'typing_work',
    'sweeping_tidy',
    'charging_sip',
  ];

  // 四套道具活动是“按下才出场”的表演：默认不参与听歌分档，只在待机/休息期出现。
  const ACTIVITY_STANCES = ['wooden_fish', 'typing_work', 'sweeping_tidy', 'charging_sip'];

  const ACTIVITY_LABELS = {
    wooden_fish: '安静敲木鱼',
    typing_work: '对着笔记本打字',
    sweeping_tidy: '扫地整理',
    charging_sip: '捧能量杯歇着',
  };

  // 活动 → 道具层节点 class，pet-motion 与单测共用同一份映射。
  const ACTIVITY_PROPS = {
    wooden_fish: 'prop-wooden-fish',
    typing_work: 'prop-typing',
    sweeping_tidy: 'prop-sweeping',
    charging_sip: 'prop-charging',
  };

  const STANCES = {
    calm_float: {
      id: 'calm_float',
      label: '平稳悬浮',
      group: 'idle',
      mood: 'idle',
      head: { tilt: 0, rise: 0, turn: 0 },
      eyes: { x: 0, y: 0 },
      antenna: { tilt: -2, scaleY: 1 },
      core: { temperature: 'cyan', glow: 0.6 },
      arms: { L: { lift: 2, fold: 8, shrug: 0 }, R: { lift: 2, fold: 8, shrug: 0 } },
      dwell: [9000, 16000],
      breathScale: 1,
      tags: ['subtle', 'nod', 'tilt', 'scan'],
      next: ['daydream', 'curious_scan', 'focus_quiet'],
    },
    daydream: {
      id: 'daydream',
      label: '放空微仰',
      group: 'idle',
      mood: 'curious',
      head: { tilt: -5, rise: -2, turn: 0 },
      eyes: { x: -2, y: -5 },
      antenna: { tilt: 5, scaleY: 1.02 },
      core: { temperature: 'cyan', glow: 0.48 },
      arms: { L: { lift: 4, fold: 4, shrug: 0 }, R: { lift: 3, fold: 6, shrug: 0 } },
      dwell: [12000, 22000],
      breathScale: 1.45,
      tags: ['tilt', 'subtle', 'scan'],
      next: ['calm_float', 'curious_scan', 'drowsy'],
    },
    curious_scan: {
      id: 'curious_scan',
      label: '左右巡视',
      group: 'idle',
      mood: 'curious',
      head: { tilt: 0, rise: 0, turn: 0 },
      eyes: { x: 0, y: -1 },
      antenna: { tilt: 7, scaleY: 1.03 },
      core: { temperature: 'cyan', glow: 0.7 },
      arms: { L: { lift: 5, fold: 6, shrug: 0 }, R: { lift: 5, fold: 6, shrug: 0 } },
      dwell: [8000, 14000],
      breathScale: 0.95,
      tags: ['scan', 'tilt', 'nod'],
      next: ['calm_float', 'daydream', 'focus_quiet'],
    },
    bored_slump: {
      id: 'bored_slump',
      label: '无聊低头',
      group: 'idle',
      mood: 'idle',
      head: { tilt: 5, rise: 4, turn: 0 },
      eyes: { x: 2, y: 3 },
      antenna: { tilt: -9, scaleY: 0.94 },
      core: { temperature: 'cyan', glow: 0.4 },
      arms: { L: { lift: -4, fold: 10, shrug: -1 }, R: { lift: -4, fold: 10, shrug: -1 } },
      dwell: [11000, 19000],
      breathScale: 1.3,
      tags: ['fidget', 'subtle', 'tilt'],
      next: ['drowsy', 'calm_float', 'daydream'],
    },
    drowsy: {
      id: 'drowsy',
      label: '犯困前兆',
      group: 'idle',
      mood: 'drowsy',
      head: { tilt: 7, rise: 5, turn: 0 },
      eyes: { x: 0, y: 3 },
      antenna: { tilt: -12, scaleY: 0.9 },
      core: { temperature: 'cyan', glow: 0.32 },
      arms: { L: { lift: -6, fold: 12, shrug: -1 }, R: { lift: -6, fold: 12, shrug: -1 } },
      dwell: [9000, 15000],
      breathScale: 1.7,
      tags: ['subtle', 'nod', 'tilt'],
      next: ['deep_sleep', 'bored_slump', 'calm_float'],
    },
    deep_sleep: {
      id: 'deep_sleep',
      label: '代码雨深睡',
      group: 'sleep',
      mood: 'sleep',
      head: { tilt: -10, rise: 10, turn: 0 },
      eyes: { x: 0, y: 6 },
      antenna: { tilt: -8, scaleY: 0.9 },
      core: { temperature: 'violet', glow: 0.14 },
      arms: { L: { lift: -8, fold: 10, shrug: -1 }, R: { lift: -8, fold: 10, shrug: -1 } },
      dwell: [26000, 40000],
      breathScale: 2.2,
      tags: [],
      next: ['calm_float'],
    },
    vibe_chill: {
      id: 'vibe_chill',
      label: '慢歌陶醉',
      group: 'listen',
      mood: 'listen',
      head: { tilt: -3, rise: 0, turn: 0 },
      eyes: { x: -1, y: 1 },
      antenna: { tilt: -5, scaleY: 1 },
      core: { temperature: 'cyan', glow: 0.78 },
      arms: { L: { lift: 6, fold: 8, shrug: 0 }, R: { lift: 5, fold: 9, shrug: 0 } },
      dwell: [9000, 16000],
      breathScale: 0.85,
      tags: ['nod', 'tilt', 'subtle', 'wave'],
      next: ['vibe_groove', 'calm_float', 'vibe_chill'],
    },
    vibe_groove: {
      id: 'vibe_groove',
      label: '律动点头',
      group: 'listen',
      mood: 'happy',
      head: { tilt: 2, rise: 1, turn: 0 },
      eyes: { x: 0, y: 0 },
      antenna: { tilt: 6, scaleY: 1.04 },
      core: { temperature: 'warm', glow: 0.95 },
      arms: { L: { lift: 12, fold: 6, shrug: 1 }, R: { lift: 12, fold: 6, shrug: 1 } },
      dwell: [7000, 12000],
      breathScale: 0.7,
      tags: ['nod', 'dance', 'tilt', 'cheer'],
      next: ['vibe_hype', 'vibe_chill', 'vibe_groove'],
    },
    vibe_hype: {
      id: 'vibe_hype',
      label: '副歌高能',
      group: 'listen',
      mood: 'happy',
      head: { tilt: -1, rise: -1, turn: 0 },
      eyes: { x: 0, y: -1 },
      antenna: { tilt: 12, scaleY: 1.08 },
      core: { temperature: 'warm', glow: 1.1 },
      arms: { L: { lift: 22, fold: 2, shrug: 2 }, R: { lift: 22, fold: 2, shrug: 2 } },
      dwell: [5000, 9000],
      breathScale: 0.55,
      tags: ['cheer', 'dance', 'wave', 'nod'],
      next: ['vibe_groove', 'vibe_chill', 'vibe_hype'],
    },
    shy_peek: {
      id: 'shy_peek',
      label: '害羞偷看',
      group: 'emotion',
      mood: 'shy',
      head: { tilt: -8, rise: 2, turn: 0 },
      eyes: { x: -4, y: 1 },
      antenna: { tilt: -14, scaleY: 0.94 },
      core: { temperature: 'warm', glow: 0.6 },
      arms: { L: { lift: 10, fold: 24, shrug: 0 }, R: { lift: 8, fold: 20, shrug: 0 } },
      dwell: [7000, 12000],
      breathScale: 1.15,
      tags: ['tilt', 'subtle', 'wave'],
      next: ['calm_float', 'daydream', 'shy_peek'],
    },
    sulky: {
      id: 'sulky',
      label: '被连戳闹别扭',
      group: 'emotion',
      mood: 'sulky',
      head: { tilt: 9, rise: 3, turn: 0 },
      eyes: { x: 4, y: 2 },
      antenna: { tilt: -16, scaleY: 0.88 },
      core: { temperature: 'coral', glow: 0.5 },
      arms: { L: { lift: -8, fold: 16, shrug: -1 }, R: { lift: -8, fold: 16, shrug: -1 } },
      dwell: [9000, 14000],
      breathScale: 1.2,
      tags: ['fidget', 'nod', 'tilt', 'subtle'],
      next: ['calm_float', 'bored_slump', 'sulky'],
    },
    focus_quiet: {
      id: 'focus_quiet',
      label: '专注安静',
      group: 'emotion',
      mood: 'focus',
      head: { tilt: 1, rise: -1, turn: 0 },
      eyes: { x: 0, y: -1 },
      antenna: { tilt: 3, scaleY: 0.98 },
      core: { temperature: 'amber', glow: 0.85 },
      arms: { L: { lift: 3, fold: 7, shrug: 0 }, R: { lift: 3, fold: 7, shrug: 0 } },
      dwell: [12000, 20000],
      breathScale: 0.8,
      tags: ['subtle', 'nod', 'scan', 'tilt'],
      next: ['focus_quiet', 'calm_float', 'curious_scan'],
    },
    // ------------------------------------------------------------- Pack A · activities
    // 四套活动姿态的共同约束：手臂仍然挂在肩侧，道具层负责“身前的东西”，
    // 因此手部安全包络与既有 12 个 Stance 完全一致，零穿模。
    wooden_fish: {
      id: 'wooden_fish',
      label: '安静敲木鱼',
      group: 'activity',
      mood: 'calm_closed',
      head: { tilt: 2, rise: 3, turn: 0 },
      eyes: { x: 0, y: 2 },
      antenna: { tilt: -4, scaleY: 0.97 },
      core: { temperature: 'warm', glow: 0.7 },
      arms: { L: { lift: 4, fold: 10, shrug: 0 }, R: { lift: 0, fold: 12, shrug: 0 } },
      dwell: [12000, 20000],
      breathScale: 1.5,
      tags: ['subtle', 'nod'],
      next: ['wooden_fish', 'charging_sip', 'calm_float'],
    },
    typing_work: {
      id: 'typing_work',
      label: '对着笔记本打字',
      group: 'activity',
      mood: 'focus',
      head: { tilt: 3, rise: 2, turn: 0 },
      eyes: { x: 0, y: -1 },
      antenna: { tilt: 4, scaleY: 1 },
      core: { temperature: 'amber', glow: 0.85 },
      arms: { L: { lift: 7, fold: 16, shrug: 0 }, R: { lift: 7, fold: 16, shrug: 0 } },
      dwell: [14000, 22000],
      breathScale: 0.8,
      tags: ['fidget', 'subtle'],
      next: ['typing_work', 'focus_quiet', 'calm_float'],
    },
    sweeping_tidy: {
      id: 'sweeping_tidy',
      label: '扫地整理',
      group: 'activity',
      mood: 'focus',
      head: { tilt: 6, rise: 4, turn: 0 },
      eyes: { x: -1, y: 3 },
      antenna: { tilt: -6, scaleY: 0.95 },
      core: { temperature: 'cyan', glow: 0.6 },
      arms: { L: { lift: -3, fold: 12, shrug: -1 }, R: { lift: 3, fold: 18, shrug: 0 } },
      dwell: [11000, 18000],
      breathScale: 1.1,
      tags: ['fidget', 'nod'],
      next: ['sweeping_tidy', 'charging_sip', 'calm_float'],
    },
    charging_sip: {
      id: 'charging_sip',
      label: '捧能量杯歇着',
      group: 'activity',
      mood: 'happy',
      head: { tilt: -2, rise: 1, turn: 0 },
      eyes: { x: 0, y: 1 },
      antenna: { tilt: 2, scaleY: 1.02 },
      core: { temperature: 'warm', glow: 0.9 },
      arms: { L: { lift: 9, fold: 24, shrug: 1 }, R: { lift: 9, fold: 24, shrug: 1 } },
      dwell: [16000, 26000],
      breathScale: 1.6,
      tags: ['subtle', 'tilt'],
      next: ['charging_sip', 'calm_float', 'daydream'],
    },
  };

  // ------------------------------------------------------------- atoms

  const h = (tilt = 0, rise = 0, x = 0) => ({ tilt, rise, x });
  const a = (tilt = 0, scaleY = 1) => ({ tilt, scaleY });
  const eye = (x = 0, y = 0) => ({ x, y });
  const bar = (scaleY = 1) => ({ scaleY });
  const arm = (lift = 0, fold = 0, shrug = 0) => ({ lift, fold, shrug });
  const bodyMove = (y = 0, scaleX = 1, scaleY = 1) => ({ y, scaleX, scaleY });
  const neckMove = (y = 0, scaleY = 1, tilt = 0) => ({ y, scaleY, tilt });

  const ATOMS = {
    startup: {
      id: 'startup',
      label: 'subtle',
      tags: ['subtle', 'nod'],
      duration: 1250,
      mood: 'surprised',
      mirror: 'lateral',
      head: [[0, h(0, 2)], [0.35, h(1, -3)], [0.72, h(0, 0)], [1, h(0, 0)]],
      antenna: [[0, a(0, 0.92)], [0.28, a(-12, 1)], [0.58, a(8, 1)], [1, a(0, 1)]],
      arms: {
        L: [[0, arm(0, 0, 0)], [0.48, arm(72, -40, 2)], [0.82, arm(15, -10, 0)], [1, arm(0, 0, 0)]],
        R: [[0, arm(0, 0, 0)], [0.48, arm(72, -40, 2)], [0.82, arm(15, -10, 0)], [1, arm(0, 0, 0)]],
      },
    },
    sleepyStretch: {
      id: 'sleepyStretch',
      label: 'subtle',
      tags: ['subtle', 'tilt'],
      duration: 1350,
      mood: 'sleep',
      mirror: 'lateral',
      head: [[0, h(0, 0)], [0.44, h(1.6, 1.6)], [0.72, h(-1.4, -0.8)], [1, h(0, 0)]],
      antenna: [[0, a(0, 0.9)], [0.48, a(-3, 0.88)], [1, a(0, 0.9)]],
    },
    doubleNod: {
      id: 'doubleNod',
      label: 'nod',
      tags: ['nod', 'subtle'],
      duration: 940,
      mood: 'happy',
      mirror: 'lateral',
      head: [[0, h(0, 0)], [0.2, h(2.5, 4)], [0.4, h(-1, -2)], [0.6, h(2, 3)], [0.78, h(-0.5, -1)], [1, h(0, 0)]],
      antenna: [[0, a(0)], [0.22, a(-8)], [0.42, a(5)], [0.64, a(-6)], [1, a(0)]],
      eyeBars: [[0, bar(1)], [0.24, bar(0.68)], [0.56, bar(0.86)], [1, bar(1)]],
    },
    thinkTap: {
      id: 'thinkTap',
      label: 'fidget',
      tags: ['fidget', 'tilt'],
      duration: 1500,
      mood: 'thinking',
      mirror: 'lateral',
      head: [[0, h(0, 0)], [0.28, h(7, 1, 1)], [0.72, h(5.5, 2, 1)], [1, h(0, 0)]],
      eyes: [[0, eye(0, 0)], [0.3, eye(1.2, -1)], [0.68, eye(1.6, -1)], [1, eye(0, 0)]],
      antenna: [[0, a(0)], [0.3, a(9)], [0.7, a(6)], [1, a(0)]],
      arms: {
        R: [[0, arm(0, 0, 0)], [0.28, arm(34, 18, 1)], [0.42, arm(25, 26, 1)], [0.55, arm(35, 18, 1)], [0.68, arm(27, 26, 1)], [0.8, arm(33, 18, 1)], [1, arm(0, 0, 0)]],
      },
    },
    leanLeft: {
      id: 'leanLeft',
      label: 'tilt',
      tags: ['tilt', 'subtle'],
      duration: 1240,
      mood: 'listen',
      mirror: 'lateral',
      head: [[0, h(0, 0)], [0.34, h(-8, 2, -2)], [0.7, h(-7, 2, -2)], [1, h(0, 0)]],
      antenna: [[0, a(0)], [0.38, a(-12)], [0.7, a(-8)], [1, a(0)]],
      arms: { L: [[0, arm(0, 0, 0)], [0.4, arm(10, 4, 1)], [1, arm(0, 0, 0)]] },
    },
    leanRight: {
      id: 'leanRight',
      label: 'tilt',
      tags: ['tilt', 'subtle'],
      duration: 1240,
      mood: 'curious',
      mirror: 'lateral',
      head: [[0, h(0, 0)], [0.34, h(8, 2, 2)], [0.7, h(7, 2, 2)], [1, h(0, 0)]],
      antenna: [[0, a(0)], [0.38, a(12)], [0.7, a(8)], [1, a(0)]],
      arms: { R: [[0, arm(0, 0, 0)], [0.4, arm(10, 4, 1)], [1, arm(0, 0, 0)]] },
    },
    lookAround: {
      id: 'lookAround',
      label: 'scan',
      tags: ['scan', 'tilt'],
      duration: 1450,
      mood: 'curious',
      mirror: 'lateral',
      head: [[0, h(0, 0)], [0.25, h(-7, 0, -1)], [0.48, h(-5, 0, -1)], [0.72, h(7, 0, 1)], [1, h(0, 0)]],
      eyes: [[0, eye(0, 0)], [0.25, eye(-2.4, 0)], [0.48, eye(-1.8, 0)], [0.72, eye(2.4, 0)], [1, eye(0, 0)]],
      antenna: [[0, a(0)], [0.27, a(9)], [0.72, a(-7)], [1, a(0)]],
    },
    quickNod: {
      id: 'quickNod',
      label: 'nod',
      tags: ['nod'],
      duration: 780,
      mood: 'happy',
      mirror: 'lateral',
      head: [[0, h(0, 0)], [0.25, h(2, 3)], [0.55, h(-1, -2)], [1, h(0, 0)]],
      antenna: [[0, a(0)], [0.35, a(-6)], [0.72, a(3)], [1, a(0)]],
    },
    shrug: {
      id: 'shrug',
      label: 'fidget',
      tags: ['fidget', 'tilt'],
      duration: 1050,
      mood: 'surprised',
      mirror: 'none',
      head: [[0, h(0, 0)], [0.4, h(-2, -1)], [1, h(0, 0)]],
      arms: {
        L: [[0, arm(0, 0, 0)], [0.34, arm(22, 4, 6)], [0.62, arm(17, 4, 6)], [1, arm(0, 0, 0)]],
        R: [[0, arm(0, 0, 0)], [0.34, arm(22, 4, 6)], [0.62, arm(17, 4, 6)], [1, arm(0, 0, 0)]],
      },
    },
    antennaFlick: {
      id: 'antennaFlick',
      label: 'subtle',
      tags: ['subtle'],
      duration: 900,
      mood: 'curious',
      mirror: 'lateral',
      antenna: [[0, a(0)], [0.16, a(18)], [0.34, a(-11)], [0.51, a(7)], [0.7, a(-4)], [1, a(0)]],
      head: [[0, h(0, 0)], [0.35, h(2, -1)], [1, h(0, 0)]],
    },
    antennaSweep: {
      id: 'antennaSweep',
      label: 'scan',
      tags: ['scan', 'subtle'],
      duration: 1040,
      mood: 'happy',
      mirror: 'lateral',
      antenna: [[0, a(0)], [0.15, a(20)], [0.31, a(-16)], [0.47, a(12)], [0.63, a(-9)], [0.78, a(5)], [1, a(0)]],
      head: [[0, h(0, 0)], [0.28, h(-2, 0)], [0.6, h(2, 0)], [1, h(0, 0)]],
      eyeBars: [[0, bar(1)], [0.24, bar(1.08)], [0.62, bar(0.9)], [1, bar(1)]],
    },
    stretch: {
      id: 'stretch',
      label: 'cheer',
      tags: ['cheer', 'subtle'],
      duration: 1350,
      mood: 'happy',
      mirror: 'lateral',
      head: [[0, h(0, 0)], [0.4, h(2, -3)], [1, h(0, 0)]],
      neck: [[0, neckMove(0, 1, 0)], [0.4, neckMove(-2, 1.03, 0)], [1, neckMove(0, 1, 0)]],
      arms: {
        L: [[0, arm(0, 0, 0)], [0.42, arm(100, -65, 4)], [0.68, arm(88, -55, 3)], [1, arm(0, 0, 0)]],
        R: [[0, arm(0, 0, 0)], [0.42, arm(100, -65, 4)], [0.68, arm(88, -55, 3)], [1, arm(0, 0, 0)]],
      },
    },
    happyPulse: {
      id: 'happyPulse',
      label: 'subtle',
      tags: ['subtle', 'nod'],
      duration: 1250,
      mood: 'happy',
      mirror: 'none',
      eyeBars: [[0, bar(1)], [0.32, bar(0.68)], [0.68, bar(0.74)], [1, bar(1)]],
      antenna: [[0, a(0)], [0.35, a(-7)], [0.6, a(5)], [1, a(0)]],
      arms: {
        L: [[0, arm(0, 0, 0)], [0.38, arm(13, 3, 0)], [1, arm(0, 0, 0)]],
        R: [[0, arm(0, 0, 0)], [0.38, arm(13, 3, 0)], [1, arm(0, 0, 0)]],
      },
    },
    curiousPeek: {
      id: 'curiousPeek',
      label: 'scan',
      tags: ['scan', 'tilt'],
      duration: 1200,
      mood: 'curious',
      mirror: 'lateral',
      head: [[0, h(0, 0)], [0.38, h(-8, 2, -1)], [0.68, h(-6, 2, -1)], [1, h(0, 0)]],
      eyes: [[0, eye(0, 0)], [0.37, eye(-1.2, 0.3)], [0.72, eye(1, 0)], [1, eye(0, 0)]],
      antenna: [[0, a(0)], [0.28, a(13)], [0.66, a(10)], [1, a(0)]],
    },
    listenTilt: {
      id: 'listenTilt',
      label: 'tilt',
      tags: ['tilt', 'subtle'],
      duration: 1380,
      mood: 'listen',
      mirror: 'lateral',
      head: [[0, h(0, 0)], [0.28, h(-9, 2, -2)], [0.72, h(-7, 3, -1)], [1, h(0, 0)]],
      eyes: [[0, eye(0, 0)], [0.3, eye(-1.4, -0.5)], [0.7, eye(-1, 0)], [1, eye(0, 0)]],
      antenna: [[0, a(0)], [0.3, a(15)], [0.66, a(10)], [1, a(0)]],
      arms: { L: [[0, arm(0, 0, 0)], [0.35, arm(14, 4, 1)], [0.68, arm(8, 2, 0)], [1, arm(0, 0, 0)]] },
    },
    surprisedLook: {
      id: 'surprisedLook',
      label: 'fidget',
      tags: ['fidget', 'nod'],
      duration: 1080,
      mood: 'surprised',
      mirror: 'lateral',
      head: [[0, h(0, 0)], [0.2, h(4, -4)], [0.38, h(1, -3)], [0.68, h(-3, -1)], [1, h(0, 0)]],
      eyes: [[0, eye(0, 0)], [0.18, eye(2.2, -1)], [0.56, eye(-1.8, 0)], [1, eye(0, 0)]],
      antenna: [[0, a(0)], [0.2, a(-20, 1.08)], [0.44, a(14)], [0.66, a(-6)], [1, a(0)]],
      arms: {
        L: [[0, arm(0, 0, 0)], [0.28, arm(19, -2, 2)], [0.6, arm(12, -1, 1)], [1, arm(0, 0, 0)]],
        R: [[0, arm(0, 0, 0)], [0.28, arm(19, -2, 2)], [0.6, arm(12, -1, 1)], [1, arm(0, 0, 0)]],
      },
    },
    happyWave: {
      id: 'happyWave',
      label: 'wave',
      tags: ['wave', 'cheer'],
      duration: 1650,
      mood: 'happy',
      mirror: 'side',
      head: [[0, h(0, 0)], [0.28, h(4, -1)], [0.72, h(5, -1)], [1, h(0, 0)]],
      antenna: [[0, a(0)], [0.28, a(-9)], [0.5, a(7)], [0.72, a(-4)], [1, a(0)]],
      eyeBars: [[0, bar(1)], [0.24, bar(0.72)], [0.72, bar(0.78)], [1, bar(1)]],
      arms: {
        R: [[0, arm(0, 0, 0)], [0.2, arm(96, -60, 2)], [0.37, arm(78, -48, 1)], [0.53, arm(100, -62, 2)], [0.7, arm(78, -48, 1)], [0.84, arm(94, -58, 2)], [1, arm(0, 0, 0)]],
      },
    },
    doubleWave: {
      id: 'doubleWave',
      label: 'wave',
      tags: ['wave', 'cheer'],
      duration: 1780,
      mood: 'happy',
      mirror: 'side',
      head: [[0, h(0, 0)], [0.25, h(-3, -2)], [0.52, h(3, -2)], [0.76, h(-2, -1)], [1, h(0, 0)]],
      antenna: [[0, a(0)], [0.26, a(-11)], [0.52, a(9)], [0.76, a(-5)], [1, a(0)]],
      eyeBars: [[0, bar(1)], [0.24, bar(0.62)], [0.7, bar(0.72)], [1, bar(1)]],
      arms: {
        L: [[0, arm(0, 0, 0)], [0.18, arm(104, -70, 3)], [0.34, arm(82, -55, 2)], [0.5, arm(108, -72, 3)], [0.66, arm(84, -56, 2)], [0.8, arm(100, -66, 3)], [1, arm(0, 0, 0)]],
        R: [[0, arm(0, 0, 0)], [0.18, arm(104, -70, 3)], [0.34, arm(82, -55, 2)], [0.5, arm(108, -72, 3)], [0.66, arm(84, -56, 2)], [0.8, arm(100, -66, 3)], [1, arm(0, 0, 0)]],
      },
    },
    doubleTake: {
      id: 'doubleTake',
      label: 'scan',
      tags: ['scan', 'fidget'],
      duration: 1380,
      mood: 'surprised',
      mirror: 'lateral',
      head: [[0, h(0, 0)], [0.2, h(-6, 0, -1)], [0.44, h(9, -1, 1)], [0.62, h(7, 0, 1)], [1, h(0, 0)]],
      eyes: [[0, eye(0, 0)], [0.2, eye(-2, 0)], [0.44, eye(2, -1)], [1, eye(0, 0)]],
      eyeBars: [[0, bar(1)], [0.2, bar(1.18)], [0.48, bar(1.2)], [1, bar(1)]],
      antenna: [[0, a(0)], [0.28, a(-8)], [0.5, a(11)], [1, a(0)]],
    },
    ponder: {
      id: 'ponder',
      label: 'tilt',
      tags: ['tilt', 'subtle'],
      duration: 1450,
      mood: 'curious',
      mirror: 'lateral',
      head: [[0, h(0, 0)], [0.3, h(8, 1, 1)], [0.68, h(7, 1, 1)], [1, h(0, 0)]],
      eyes: [[0, eye(0, 0)], [0.3, eye(1.3, -0.8)], [0.68, eye(-0.7, -0.3)], [1, eye(0, 0)]],
      antenna: [[0, a(0)], [0.34, a(7)], [0.7, a(5)], [1, a(0)]],
    },
    winkFlash: {
      id: 'winkFlash',
      label: 'subtle',
      tags: ['subtle', 'wave'],
      duration: 760,
      mood: 'wink',
      mirror: 'side',
      head: [[0, h(0, 0)], [0.34, h(3, -1)], [0.72, h(2, 0)], [1, h(0, 0)]],
      antenna: [[0, a(0)], [0.32, a(-10)], [0.62, a(6)], [1, a(0)]],
      arms: { R: [[0, arm(0, 0, 0)], [0.34, arm(16, 2, 1)], [1, arm(0, 0, 0)]] },
    },
    excitedShiver: {
      id: 'excitedShiver',
      label: 'fidget',
      tags: ['fidget', 'cheer'],
      duration: 1180,
      mood: 'happy',
      mirror: 'lateral',
      head: [[0, h(0, 0)], [0.16, h(-3, -2)], [0.34, h(3, -3)], [0.52, h(-2, -2)], [0.7, h(2, -3)], [1, h(0, 0)]],
      eyeBars: [[0, bar(1)], [0.32, bar(0.58)], [0.62, bar(0.72)], [1, bar(1)]],
      arms: {
        L: [[0, arm(0, 0, 0)], [0.3, arm(18, 2, 1)], [0.55, arm(7, 1, 0)], [0.74, arm(14, 2, 1)], [1, arm(0, 0, 0)]],
        R: [[0, arm(0, 0, 0)], [0.3, arm(18, 2, 1)], [0.55, arm(7, 1, 0)], [0.74, arm(14, 2, 1)], [1, arm(0, 0, 0)]],
      },
    },
    cheer: {
      id: 'cheer',
      label: 'cheer',
      tags: ['cheer', 'wave'],
      duration: 1450,
      mood: 'happy',
      mirror: 'lateral',
      head: [[0, h(0, 0)], [0.34, h(-2, -4)], [0.68, h(-2, -3)], [1, h(0, 0)]],
      antenna: [[0, a(0)], [0.3, a(-10)], [0.62, a(8)], [1, a(0)]],
      eyeBars: [[0, bar(1)], [0.34, bar(0.66)], [0.7, bar(0.72)], [1, bar(1)]],
      arms: {
        L: [[0, arm(0, 0, 0)], [0.35, arm(100, -72, 4)], [0.7, arm(88, -60, 3)], [1, arm(0, 0, 0)]],
        R: [[0, arm(0, 0, 0)], [0.35, arm(100, -72, 4)], [0.7, arm(88, -60, 3)], [1, arm(0, 0, 0)]],
      },
    },
    tinyHop: {
      id: 'tinyHop',
      label: 'dance',
      tags: ['dance', 'cheer'],
      duration: 980,
      mood: 'happy',
      mirror: 'none',
      body: [[0, bodyMove(0, 1, 1)], [0.18, bodyMove(1, 1.025, 0.975)], [0.44, bodyMove(-6, 0.985, 1.018)], [0.7, bodyMove(-1, 1.01, 0.99)], [1, bodyMove(0, 1, 1)]],
      head: [[0, h(0, 0)], [0.18, h(-2, 2)], [0.44, h(2, -2)], [1, h(0, 0)]],
      antenna: [[0, a(0)], [0.24, a(15)], [0.54, a(-11)], [1, a(0)]],
      arms: {
        L: [[0, arm(0, 0, 0)], [0.4, arm(26, -35, 2)], [1, arm(0, 0, 0)]],
        R: [[0, arm(0, 0, 0)], [0.4, arm(26, -35, 2)], [1, arm(0, 0, 0)]],
      },
    },
    proudPuff: {
      id: 'proudPuff',
      label: 'cheer',
      tags: ['cheer', 'tilt'],
      duration: 1460,
      mood: 'proud',
      mirror: 'lateral',
      head: [[0, h(0, 0)], [0.3, h(-3, -3)], [0.72, h(-2, -3)], [1, h(0, 0)]],
      neck: [[0, neckMove(0, 1, 0)], [0.34, neckMove(-2, 1.05, 0)], [0.72, neckMove(-1, 1.03, 0)], [1, neckMove(0, 1, 0)]],
      antenna: [[0, a(0)], [0.28, a(13)], [0.7, a(9)], [1, a(0)]],
      arms: {
        L: [[0, arm(0, 0, 0)], [0.3, arm(55, -45, 4)], [0.7, arm(48, -38, 3)], [1, arm(0, 0, 0)]],
        R: [[0, arm(0, 0, 0)], [0.3, arm(55, -45, 4)], [0.7, arm(48, -38, 3)], [1, arm(0, 0, 0)]],
      },
    },
    danceLeft: {
      id: 'danceLeft',
      label: 'dance',
      tags: ['dance', 'cheer'],
      duration: 1050,
      mood: 'happy',
      mirror: 'side',
      head: [[0, h(0, 0)], [0.3, h(-6, -1)], [0.7, h(2, 0)], [1, h(0, 0)]],
      arms: { L: [[0, arm(0, 0, 0)], [0.3, arm(68, -52, 3)], [0.58, arm(48, -36, 1)], [1, arm(0, 0, 0)]] },
    },
    danceRight: {
      id: 'danceRight',
      label: 'dance',
      tags: ['dance', 'cheer'],
      duration: 1050,
      mood: 'happy',
      mirror: 'side',
      head: [[0, h(0, 0)], [0.3, h(6, -1)], [0.7, h(-2, 0)], [1, h(0, 0)]],
      arms: { R: [[0, arm(0, 0, 0)], [0.3, arm(68, -52, 3)], [0.58, arm(48, -36, 1)], [1, arm(0, 0, 0)]] },
    },
    danceSpin: {
      id: 'danceSpin',
      label: 'dance',
      tags: ['dance', 'fidget'],
      duration: 1300,
      mood: 'surprised',
      mirror: 'lateral',
      head: [[0, h(0, 0)], [0.2, h(-9, -2)], [0.44, h(8, -1)], [0.67, h(-5, 0)], [1, h(0, 0)]],
      antenna: [[0, a(0)], [0.22, a(16)], [0.5, a(-12)], [0.74, a(7)], [1, a(0)]],
      arms: {
        L: [[0, arm(0, 0, 0)], [0.24, arm(70, -54, 3)], [0.52, arm(45, -35, 1)], [0.74, arm(64, -50, 2)], [1, arm(0, 0, 0)]],
        R: [[0, arm(0, 0, 0)], [0.24, arm(70, -54, 3)], [0.52, arm(45, -35, 1)], [0.74, arm(64, -50, 2)], [1, arm(0, 0, 0)]],
      },
    },
  };

  const ATOM_IDS = Object.keys(ATOMS);
  const ATOM_LABELS = ['nod', 'tilt', 'wave', 'scan', 'cheer', 'dance', 'subtle', 'fidget'];

  // 为每个原子补齐允许的镜像/速度/幅度范围，供导演参数注入与调试栏展示。
  for (const atom of Object.values(ATOMS)) {
    atom.speedRange = atom.speedRange || ARM_LIMITS.speed.slice();
    atom.intensityRange = atom.intensityRange || ARM_LIMITS.intensity.slice();
    atom.mirrorRange = atom.mirrorRange || (atom.mirror === 'none' ? [1] : ARM_LIMITS.mirror.slice());
  }

  // ------------------------------------------------------------- sequences

  const SEQUENCES = {
    drowsy_fight: {
      id: 'drowsy_fight',
      label: '困到强撑',
      mood: 'drowsy',
      duration: 6800,
      tags: ['subtle', 'nod', 'tilt'],
      endStance: 'drowsy',
      steps: [
        { at: 0, dur: 1000, mood: 'drowsy', head: { tilt: 5, rise: 6 }, eyes: { x: 0, y: 3 }, antenna: { tilt: -6 }, easing: 'ease-in-out' },
        { at: 1100, dur: 900, mood: 'drowsy', head: { tilt: 10, rise: 11 }, easing: 'cubic-bezier(0.4,0,0.6,1)' },
        { at: 2200, dur: 700, mood: 'surprised', head: { tilt: -3, rise: -4 }, antenna: { tilt: 14 }, easing: 'ease-out' },
        { at: 3200, dur: 1000, mood: 'drowsy', head: { tilt: 8, rise: 9 }, antenna: { tilt: -8 }, easing: 'ease-in-out' },
        { at: 4500, dur: 1200, mood: 'drowsy', head: { tilt: 12, rise: 13 }, arms: { L: { lift: -8, fold: 12 }, R: { lift: -8, fold: 12 } }, core: { temperature: 'violet' }, easing: 'ease-in-out' },
        { at: 5900, dur: 800, mood: 'sleep', head: { tilt: 14, rise: 15 }, easing: 'ease-in' },
      ],
    },
    signal_hunt: {
      id: 'signal_hunt',
      label: '寻找信号',
      mood: 'curious',
      duration: 5200,
      tags: ['scan', 'subtle'],
      endStance: 'curious_scan',
      steps: [
        { at: 0, dur: 800, mood: 'curious', antenna: { tilt: -18 }, head: { tilt: -4 }, eyes: { x: -3, y: 0 }, sideLights: { left: 1, right: 0.2 } },
        { at: 900, dur: 800, antenna: { tilt: 18 }, head: { tilt: 4 }, eyes: { x: 3, y: 0 }, sideLights: { left: 0.2, right: 1 } },
        { at: 1800, dur: 700, antenna: { tilt: -14 }, sideLights: { left: 1, right: 0.2 } },
        { at: 2600, dur: 700, antenna: { tilt: 14 }, sideLights: { left: 0.2, right: 1 } },
        { at: 3500, dur: 800, mood: 'happy', antenna: { tilt: 4 }, head: { tilt: 0, rise: -1 }, sideLights: { left: 0.9, right: 0.9 }, easing: 'ease-out' },
        { at: 4500, dur: 600, head: { tilt: 2, rise: 3 }, mood: 'proud', easing: 'ease-in-out' },
      ],
    },
    caught_staring: {
      id: 'caught_staring',
      label: '被抓住偷看',
      mood: 'shy',
      duration: 5600,
      tags: ['tilt', 'fidget', 'subtle'],
      endStance: 'shy_peek',
      steps: [
        { at: 0, dur: 900, mood: 'curious', eyes: { x: -4, y: -1 }, head: { tilt: -5 }, easing: 'ease-out' },
        { at: 1000, dur: 600, mood: 'surprised', head: { tilt: 4, rise: -4 }, eyes: { x: 2, y: 0 }, antenna: { tilt: 16 }, easing: 'ease-out' },
        { at: 1800, dur: 900, mood: 'shy', head: { tilt: -7, rise: 2 }, eyes: { x: 4, y: 2 }, antenna: { tilt: -14 }, easing: 'ease-in-out' },
        { at: 2900, dur: 1200, mood: 'shy', eyes: { x: 5, y: 2 }, core: { temperature: 'warm' }, easing: 'ease-in-out' },
        { at: 4300, dur: 1100, mood: 'shy', eyes: { x: -3, y: 0 }, head: { tilt: -8, rise: 1 }, easing: 'ease-in-out' },
      ],
    },
    self_check: {
      id: 'self_check',
      label: '自检',
      mood: 'focus',
      duration: 4200,
      tags: ['subtle', 'nod'],
      endStance: 'focus_quiet',
      steps: [
        { at: 0, dur: 700, mood: 'focus', head: { tilt: -2, rise: -2 }, core: { temperature: 'amber' } },
        { at: 800, dur: 800, head: { tilt: 0, rise: -4 }, body: { y: -4, scaleX: 1, scaleY: 1.01 }, antenna: { tilt: 10 } },
        { at: 1700, dur: 900, head: { tilt: 0, rise: 0 }, body: { y: 0, scaleX: 1, scaleY: 1 }, antenna: { tilt: -4 }, easing: 'ease-in-out' },
        { at: 2700, dur: 1200, mood: 'starry', core: { temperature: 'amber' }, eyeBars: { scaleY: 1.12 }, easing: 'ease-out' },
        { at: 3700, dur: 420, mood: 'focus', eyeBars: { scaleY: 1 }, easing: 'ease-out' },
      ],
    },
    groove_buildup: {
      id: 'groove_buildup',
      label: '律动蓄力',
      mood: 'happy',
      duration: 6000,
      tags: ['dance', 'nod', 'cheer'],
      endStance: 'vibe_hype',
      steps: [
        { at: 0, dur: 700, mood: 'listen', head: { tilt: 2, rise: 2 }, arms: { L: { lift: 8, fold: 8 }, R: { lift: 8, fold: 8 } } },
        { at: 800, dur: 600, head: { tilt: -2, rise: -1 }, mood: 'happy', core: { temperature: 'warm' } },
        { at: 1500, dur: 600, head: { tilt: 2, rise: 2 }, arms: { L: { lift: 16, fold: 4 }, R: { lift: 10, fold: 6 } } },
        { at: 2200, dur: 800, mood: 'happy', arms: { L: { lift: 100, fold: -60, shrug: 2 }, R: { lift: 22, fold: 2 } }, antenna: { tilt: 14 }, easing: 'ease-out' },
        { at: 3200, dur: 900, head: { tilt: -3, rise: -3 }, body: { y: -5, scaleX: 0.99, scaleY: 1.02 }, arms: { L: { lift: 110, fold: -55, shrug: 3 }, R: { lift: 108, fold: -50, shrug: 3 } }, easing: 'ease-out' },
        { at: 4300, dur: 700, body: { y: 0, scaleX: 1, scaleY: 1 }, arms: { L: { lift: 36, fold: -20 }, R: { lift: 30, fold: -16 } }, easing: 'ease-in-out' },
        { at: 5100, dur: 800, mood: 'starry', head: { tilt: 0, rise: 0 }, arms: { L: { lift: 20, fold: 6 }, R: { lift: 20, fold: 6 } }, easing: 'ease-in-out' },
      ],
    },
    overheat_poke: {
      id: 'overheat_poke',
      label: '连戳过热',
      mood: 'sulky',
      duration: 5200,
      tags: ['fidget', 'nod', 'tilt'],
      endStance: 'sulky',
      steps: [
        { at: 0, dur: 500, mood: 'surprised', head: { tilt: 0, rise: -3 }, antenna: { tilt: 20 }, core: { temperature: 'coral' }, body: { y: -2, scaleX: 1, scaleY: 1 } },
        { at: 600, dur: 500, mood: 'dizzy', head: { tilt: -6, rise: -1 }, core: { temperature: 'coral' } },
        { at: 1200, dur: 500, mood: 'dizzy', head: { tilt: 6, rise: -1 } },
        { at: 1800, dur: 700, mood: 'sulky', head: { tilt: 9, rise: 3 }, eyes: { x: 4, y: 2 }, antenna: { tilt: -18 }, arms: { L: { lift: -6, fold: 16 }, R: { lift: -6, fold: 16 } } },
        { at: 2700, dur: 1200, mood: 'sulky', head: { tilt: 11, rise: 4 }, sideLights: { left: 0.15, right: 0.15 }, core: { temperature: 'coral' }, easing: 'ease-in-out' },
        { at: 4200, dur: 900, mood: 'sulky', head: { tilt: 9, rise: 3 }, easing: 'ease-in-out' },
      ],
    },
    morning_stretch: {
      id: 'morning_stretch',
      label: '伸懒腰',
      mood: 'happy',
      duration: 5600,
      tags: ['cheer', 'subtle'],
      endStance: 'calm_float',
      steps: [
        { at: 0, dur: 700, mood: 'drowsy', head: { tilt: 3, rise: 4 } },
        { at: 800, dur: 1200, mood: 'happy', head: { tilt: -2, rise: -5 }, arms: { L: { lift: 105, fold: -45, shrug: 4 }, R: { lift: 105, fold: -45, shrug: 4 } }, antenna: { tilt: 14 }, easing: 'ease-out' },
        { at: 2200, dur: 900, head: { tilt: -3, rise: -6 }, arms: { L: { lift: 112, fold: -35, shrug: 5 }, R: { lift: 112, fold: -35, shrug: 5 } }, easing: 'ease-in-out' },
        { at: 3200, dur: 1200, mood: 'starry', head: { tilt: 0, rise: 0 }, arms: { L: { lift: 28, fold: -24 }, R: { lift: 28, fold: -24 } }, easing: 'ease-in-out' },
        { at: 4500, dur: 900, mood: 'happy', arms: { L: { lift: 2, fold: 8 }, R: { lift: 2, fold: 8 } }, antenna: { tilt: -2 } },
      ],
    },
    daydream_drift: {
      id: 'daydream_drift',
      label: '放空漂移',
      mood: 'curious',
      duration: 6400,
      tags: ['tilt', 'subtle', 'scan'],
      endStance: 'daydream',
      steps: [
        { at: 0, dur: 1400, mood: 'curious', head: { tilt: -6, rise: -4 }, eyes: { x: -2, y: -6 }, antenna: { tilt: 6 }, easing: 'ease-in-out' },
        { at: 1600, dur: 1400, head: { tilt: -9, rise: -5 }, eyes: { x: 2, y: -7 }, antenna: { tilt: 10 }, easing: 'ease-in-out' },
        { at: 3200, dur: 1200, head: { tilt: -4, rise: -3 }, eyes: { x: -3, y: -4 }, antenna: { tilt: 2 }, easing: 'ease-in-out' },
        { at: 4600, dur: 700, mood: 'surprised', head: { tilt: 5, rise: 2 }, eyes: { x: 1, y: 0 }, antenna: { tilt: -12 }, easing: 'ease-out' },
        { at: 5500, dur: 800, mood: 'curious', head: { tilt: -3, rise: -1 }, antenna: { tilt: 4 }, easing: 'ease-in-out' },
      ],
    },
    proud_encore: {
      id: 'proud_encore',
      label: '得意安可',
      mood: 'proud',
      duration: 5600,
      tags: ['cheer', 'dance', 'wave'],
      endStance: 'vibe_hype',
      steps: [
        { at: 0, dur: 800, mood: 'proud', head: { tilt: -3, rise: -3 }, body: { y: 0, scaleX: 1.02, scaleY: 1.01 }, arms: { L: { lift: 30, fold: -6 }, R: { lift: 30, fold: -6 } }, easing: 'ease-out' },
        { at: 900, dur: 900, arms: { L: { lift: 105, fold: -55, shrug: 3 }, R: { lift: 105, fold: -55, shrug: 3 } }, antenna: { tilt: 14 }, easing: 'ease-out' },
        { at: 2000, dur: 1000, mood: 'wink', head: { tilt: -4, rise: -4 }, arms: { L: { lift: 112, fold: -45, shrug: 4 }, R: { lift: 88, fold: -40 } }, easing: 'ease-in-out' },
        { at: 3100, dur: 900, mood: 'starry', arms: { L: { lift: 100, fold: -55 }, R: { lift: 104, fold: -50 } }, easing: 'ease-in-out' },
        { at: 4200, dur: 1200, mood: 'proud', head: { tilt: -2, rise: -2 }, arms: { L: { lift: 22, fold: 4 }, R: { lift: 22, fold: 4 } }, easing: 'ease-in-out' },
      ],
    },
    shy_hide: {
      id: 'shy_hide',
      label: '害羞躲藏',
      mood: 'shy',
      duration: 5200,
      tags: ['tilt', 'subtle', 'wave'],
      endStance: 'shy_peek',
      steps: [
        { at: 0, dur: 800, mood: 'surprised', head: { tilt: 3, rise: -2 }, antenna: { tilt: 14 } },
        { at: 900, dur: 1000, mood: 'shy', head: { tilt: 6, rise: 7 }, neck: { scaleY: 0.92 }, eyes: { x: -2, y: 2 }, arms: { L: { lift: 74, fold: 98, shrug: 3 }, R: { lift: 72, fold: 94, shrug: 3 } }, easing: 'ease-in-out' },
        { at: 2000, dur: 1400, head: { tilt: 7, rise: 8 }, arms: { L: { lift: 78, fold: 105 }, R: { lift: 76, fold: 100 } }, easing: 'ease-in-out' },
        { at: 3500, dur: 1000, head: { tilt: 5, rise: 6 }, eyes: { x: -5, y: 1 }, core: { temperature: 'warm' }, easing: 'ease-in-out' },
        { at: 4600, dur: 500, mood: 'shy', head: { tilt: 6, rise: 6 }, easing: 'ease-out' },
      ],
    },
  };

  const SEQUENCE_IDS = Object.keys(SEQUENCES);

  // ------------------------------------------------------------- validation

  function validateCatalog() {
    const errors = [];
    if (STANCE_IDS.length !== 16) errors.push('expected 16 stances, got ' + STANCE_IDS.length);
    if (SEQUENCE_IDS.length < 10) errors.push('expected >=10 sequences, got ' + SEQUENCE_IDS.length);
    if (ATOM_IDS.length !== 28) errors.push('expected 28 atoms, got ' + ATOM_IDS.length);

    // Pack A：四套生活活动既要存在，也必须真的挂在 activity 分组下。
    for (const id of ACTIVITY_STANCES) {
      if (!STANCES[id]) {
        errors.push('missing activity stance ' + id);
        continue;
      }
      if (STANCES[id].group !== 'activity') errors.push('activity stance ' + id + ' has group ' + STANCES[id].group);
      if (!ACTIVITY_LABELS[id]) errors.push('activity stance ' + id + ' missing label');
      if (!ACTIVITY_PROPS[id]) errors.push('activity stance ' + id + ' missing prop mapping');
    }

    for (const id of STANCE_IDS) {
      const stance = STANCES[id];
      if (!stance) errors.push('missing stance ' + id);
      continue;
    }
    for (const id of Object.keys(STANCES)) {
      const stance = STANCES[id];
      if (stance.id !== id) errors.push('stance id mismatch: ' + id);
      if (!MOODS.includes(stance.mood)) errors.push('stance ' + id + ' uses unknown mood ' + stance.mood);
      if (!stance.arms || !stance.arms.L || !stance.arms.R) errors.push('stance ' + id + ' missing arms');
      if (!Array.isArray(stance.dwell) || stance.dwell.length !== 2 || stance.dwell[0] >= stance.dwell[1]) {
        errors.push('stance ' + id + ' has invalid dwell');
      }
      if (!(stance.breathScale > 0)) errors.push('stance ' + id + ' has invalid breathScale');
      if (!Array.isArray(stance.tags)) errors.push('stance ' + id + ' missing tags');
      for (const nextId of stance.next || []) {
        if (!STANCES[nextId]) errors.push('stance ' + id + ' points to unknown stance ' + nextId);
      }
      const core = stance.core && CORE_TEMPERATURES[stance.core.temperature];
      if (!core) errors.push('stance ' + id + ' uses unknown core temperature');
    }

    for (const id of Object.keys(ATOMS)) {
      const atom = ATOMS[id];
      if (atom.id !== id) errors.push('atom id mismatch: ' + id);
      if (!ATOM_LABELS.includes(atom.label)) errors.push('atom ' + id + ' has invalid label ' + atom.label);
      if (!MOODS.includes(atom.mood)) errors.push('atom ' + id + ' uses unknown mood ' + atom.mood);
      if (!(atom.duration >= 200)) errors.push('atom ' + id + ' has invalid duration');
      if (!['none', 'side', 'lateral'].includes(atom.mirror)) errors.push('atom ' + id + ' has invalid mirror ' + atom.mirror);
      for (const key of ['head', 'eyes', 'antenna', 'body', 'neck', 'eyeBars']) {
        if (atom[key] && !Array.isArray(atom[key])) errors.push('atom ' + id + ' channel ' + key + ' is not an array');
      }
      if (atom.arms) {
        for (const side of Object.keys(atom.arms)) {
          if (side !== 'L' && side !== 'R') errors.push('atom ' + id + ' arms has invalid side ' + side);
          if (!Array.isArray(atom.arms[side])) errors.push('atom ' + id + ' arm ' + side + ' is not an array');
        }
      }
    }

    for (const id of Object.keys(SEQUENCES)) {
      const seq = SEQUENCES[id];
      if (seq.id !== id) errors.push('sequence id mismatch: ' + id);
      if (!(seq.duration >= 3000 && seq.duration <= 8000)) errors.push('sequence ' + id + ' duration outside 3~8s');
      if (!MOODS.includes(seq.mood)) errors.push('sequence ' + id + ' uses unknown mood ' + seq.mood);
      if (!Array.isArray(seq.steps) || seq.steps.length < 3) errors.push('sequence ' + id + ' needs >=3 steps');
      let last = 0;
      for (const step of seq.steps || []) {
        if (!(step.at >= last)) errors.push('sequence ' + id + ' step out of order');
        last = step.at;
        if (step.at + (step.dur || 0) > seq.duration + 1) errors.push('sequence ' + id + ' step exceeds duration');
        if (step.mood && !MOODS.includes(step.mood)) errors.push('sequence ' + id + ' step uses unknown mood ' + step.mood);
        if (step.core && !CORE_TEMPERATURES[step.core.temperature]) errors.push('sequence ' + id + ' step uses unknown core temperature');
        if (step.arms) {
          for (const side of Object.keys(step.arms)) {
            if (side !== 'L' && side !== 'R') errors.push('sequence ' + id + ' step has invalid side ' + side);
          }
        }
      }
      if (seq.endStance && !STANCES[seq.endStance]) errors.push('sequence ' + id + ' has unknown endStance');
      for (const tag of seq.tags || []) {
        if (!ATOM_LABELS.includes(tag)) errors.push('sequence ' + id + ' has invalid tag ' + tag);
      }
    }

    return { ok: errors.length === 0, errors };
  }

  function coreTemp(name) {
    return CORE_TEMPERATURES[name] || CORE_TEMPERATURES.cyan;
  }

  return {
    VERSION: '1.0.0',
    MOODS,
    MOOD_LABELS,
    TRACKS,
    CORE_TEMPERATURES,
    STANCE_IDS,
    STANCES,
    ACTIVITY_STANCES,
    ACTIVITY_LABELS,
    ACTIVITY_PROPS,
    SEQUENCE_IDS,
    SEQUENCES,
    ATOMS,
    ATOM_IDS,
    ATOM_LABELS,
    ARM_LIMITS,
    ARM_GEOMETRY,
    ARM_PRESETS,
    BODY_OUTLINE,
    HEAD_ZONES,
    clamp,
    clampAngle,
    clampPose,
    clampArmPose,
    armPosePoints,
    armPoseToCSS,
    isArmPoseSafe,
    coreTemp,
    validateCatalog,
  };
});