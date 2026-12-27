'use strict';

/* ---------------------------------------------------------------
   Lumi · pet window physics (Phase 2)

   桌宠拖拽松手后的手感：
   - 用最近 ~80ms 的窗口位移采样估算释放速度（px/ms）
   - 阻尼惯性滑行，总时长 <= 220ms，16ms 步进
   - 碰到当前显示器 workArea 边缘轻微弹性回弹，并且严格钳制不越界
   - 甩动速度超过阈值 → 通知渲染层晕眩

   纯数学、无 Electron / DOM 依赖，main.js 与 Node 单测共用。
---------------------------------------------------------------*/

const GLIDE = {
  stepMs: 16,
  maxMs: 220,
  damping: 0.86,
  minSpeed: 0.02,
  restitution: 0.42,
  velocityWindowMs: 80,
};

const DIZZY = {
  minSpeed: 1.55,
};

function clamp(value, min, max) {
  const v = Number(value);
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

function clampWindow(x, y, width, height, area) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const minX = area.x;
  const minY = area.y;
  const maxX = area.x + Math.max(0, area.width - w);
  const maxY = area.y + Math.max(0, area.height - h);
  const nx = clamp(x, minX, Math.max(minX, maxX));
  const ny = clamp(y, minY, Math.max(minY, maxY));
  return {
    x: Math.round(nx),
    y: Math.round(ny),
    clampedX: nx !== x,
    clampedY: ny !== y,
  };
}

// 只保留最近 windowMs 内的采样（默认 80ms），最多 maxSamples 个点。
function createVelocitySampler(options = {}) {
  const windowMs = Number.isFinite(options.windowMs) ? options.windowMs : GLIDE.velocityWindowMs;
  const maxSamples = Number.isFinite(options.maxSamples) ? Math.max(2, options.maxSamples) : 12;
  let samples = [];

  function prune(at) {
    while (samples.length > 1 && at - samples[0].at > windowMs) samples.shift();
    while (samples.length > maxSamples) samples.shift();
  }

  function push(x, y, at) {
    const t = Number.isFinite(at) ? at : 0;
    samples.push({ x: Number(x), y: Number(y), at: t });
    prune(t);
    return velocity();
  }

  function velocity() {
    if (samples.length < 2) return { vx: 0, vy: 0, speed: 0 };
    const first = samples[0];
    const last = samples[samples.length - 1];
    const dt = last.at - first.at;
    if (!(dt > 0)) return { vx: 0, vy: 0, speed: 0 };
    const vx = (last.x - first.x) / dt;
    const vy = (last.y - first.y) / dt;
    return { vx, vy, speed: Math.hypot(vx, vy) };
  }

  function reset() {
    samples = [];
  }

  return {
    push,
    velocity,
    reset,
    get samples() {
      return samples.slice();
    },
    windowMs,
  };
}

// 从一组 {x,y,at} 采样直接算速度（最后一点 vs 窗口内最早一点）。
function velocityFromSamples(samples, windowMs = GLIDE.velocityWindowMs) {
  if (!Array.isArray(samples) || samples.length < 2) return { vx: 0, vy: 0, speed: 0 };
  const list = samples.filter((s) => s && Number.isFinite(s.x) && Number.isFinite(s.y) && Number.isFinite(s.at));
  if (list.length < 2) return { vx: 0, vy: 0, speed: 0 };
  const last = list[list.length - 1];
  let first = list[0];
  for (let i = list.length - 2; i >= 0; i -= 1) {
    if (last.at - list[i].at > windowMs) break;
    first = list[i];
  }
  const dt = last.at - first.at;
  if (!(dt > 0)) return { vx: 0, vy: 0, speed: 0 };
  const vx = (last.x - first.x) / dt;
  const vy = (last.y - first.y) / dt;
  return { vx, vy, speed: Math.hypot(vx, vy) };
}

function isDizzyRelease(vx, vy, threshold = DIZZY.minSpeed) {
  return Math.hypot(Number(vx) || 0, Number(vy) || 0) >= threshold;
}

/**
 * 生成一段 <= maxMs 的阻尼惯性帧序列。
 * 每帧都保证窗口完整落在 area 内；越过边缘时按 restitution 回弹并反转速度。
 * 返回 frames 里的 x/y 可直接喂给 BrowserWindow.setBounds。
 */
function createGlide(options = {}) {
  const stepMs = Number.isFinite(options.stepMs) ? Math.max(1, options.stepMs) : GLIDE.stepMs;
  const maxMs = Number.isFinite(options.maxMs) ? Math.max(stepMs, options.maxMs) : GLIDE.maxMs;
  const damping = Number.isFinite(options.damping) ? clamp(options.damping, 0, 0.999) : GLIDE.damping;
  const minSpeed = Number.isFinite(options.minSpeed) ? Math.max(0, options.minSpeed) : GLIDE.minSpeed;
  const restitution = Number.isFinite(options.restitution)
    ? clamp(options.restitution, 0, 1)
    : GLIDE.restitution;
  const area = options.area || { x: 0, y: 0, width: 1920, height: 1080 };
  const width = Math.max(1, Math.round(options.width || 0));
  const height = Math.max(1, Math.round(options.height || 0));
  const start = clampWindow(
    Number.isFinite(options.x) ? options.x : area.x,
    Number.isFinite(options.y) ? options.y : area.y,
    width,
    height,
    area
  );

  const minX = area.x;
  const minY = area.y;
  const maxX = area.x + Math.max(0, area.width - width);
  const maxY = area.y + Math.max(0, area.height - height);

  let x = start.x;
  let y = start.y;
  let vx = Number(options.vx) || 0;
  let vy = Number(options.vy) || 0;
  const frames = [];
  let bounced = false;

  for (let at = stepMs; at <= maxMs; at += stepMs) {
    vx *= damping;
    vy *= damping;
    let nx = x + vx * stepMs;
    let ny = y + vy * stepMs;
    let edge = false;

    if (nx < minX) {
      nx = minX + (minX - nx) * restitution;
      vx = Math.abs(vx) * restitution;
      edge = true;
    } else if (nx > maxX) {
      nx = maxX - (nx - maxX) * restitution;
      vx = -Math.abs(vx) * restitution;
      edge = true;
    }
    if (ny < minY) {
      ny = minY + (minY - ny) * restitution;
      vy = Math.abs(vy) * restitution;
      edge = true;
    } else if (ny > maxY) {
      ny = maxY - (ny - maxY) * restitution;
      vy = -Math.abs(vy) * restitution;
      edge = true;
    }

    if (edge) bounced = true;
    // 回弹后的坐标再钳一次：无论速度多大都绝不越出工作区。
    x = clamp(nx, minX, Math.max(minX, maxX));
    y = clamp(ny, minY, Math.max(minY, maxY));
    frames.push({
      at,
      x: Math.round(x),
      y: Math.round(y),
      vx,
      vy,
      bounced: edge,
    });
    if (Math.hypot(vx, vy) < minSpeed) break;
  }

  const last = frames[frames.length - 1];
  return {
    frames,
    duration: last ? last.at : 0,
    bounced,
    final: { x: last ? last.x : start.x, y: last ? last.y : start.y },
  };
}

// Cursor polling stays slow at rest; only a drag uses the 16ms motion loop.
// Keep the press-time dimensions and skip redundant native setBounds calls.
function createDragTracker(bounds,cursor,at=Date.now()){
  const start={x:Math.round(bounds.x),y:Math.round(bounds.y),width:bounds.width,height:bounds.height};
  const pointer={x:cursor.x,y:cursor.y};let last={x:start.x,y:start.y};
  const sampler=createVelocitySampler({windowMs:GLIDE.velocityWindowMs});sampler.push(last.x,last.y,at);
  function step(p,time){const x=Math.round(start.x+p.x-pointer.x),y=Math.round(start.y+p.y-pointer.y);const changed=x!==last.x||y!==last.y;last={x,y};sampler.push(x,y,time);return {changed,bounds:{x,y,width:start.width,height:start.height}};}
  return {step,velocity:()=>sampler.velocity()};
}
module.exports = {
  createDragTracker,
  GLIDE,
  DIZZY,
  clamp,
  clampWindow,
  createVelocitySampler,
  velocityFromSamples,
  isDizzyRelease,
  createGlide,
};