'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const physics = require('../lib/pet-physics');

const AREA = { x: 0, y: 0, width: 1920, height: 1080 };
const SIZE = { width: 260, height: 236 };

test('80ms 采样窗口估算释放速度并丢弃过期采样', () => {
  assert.equal(physics.GLIDE.velocityWindowMs, 80);
  const sampler = physics.createVelocitySampler();
  assert.deepEqual(sampler.velocity(), { vx: 0, vy: 0, speed: 0 });

  sampler.push(0, 0, 0);
  sampler.push(10, 0, 16);
  sampler.push(20, 0, 32);
  sampler.push(30, 20, 48);
  const v = sampler.velocity();
  assert.ok(Math.abs(v.vx - 30 / 48) < 1e-9);
  assert.ok(Math.abs(v.vy - 20 / 48) < 1e-9);
  assert.ok(Math.abs(v.speed - Math.hypot(30, 20) / 48) < 1e-9);

  // 200ms 后旧采样全部过期：只剩单点，速度归零
  sampler.push(100, 100, 200);
  assert.deepEqual(sampler.velocity(), { vx: 0, vy: 0, speed: 0 });
  sampler.push(110, 100, 216);
  const after = sampler.velocity();
  assert.ok(Math.abs(after.vx - 10 / 16) < 1e-9);

  const direct = physics.velocityFromSamples(
    [
      { x: 0, y: 0, at: 0 },
      { x: 4, y: 0, at: 40 },
      { x: 12, y: 8, at: 80 },
    ],
    80
  );
  assert.ok(Math.abs(direct.vx - 12 / 80) < 1e-9);
  assert.ok(Math.abs(direct.vy - 8 / 80) < 1e-9);
  assert.deepEqual(physics.velocityFromSamples([]), { vx: 0, vy: 0, speed: 0 });

  sampler.reset();
  assert.equal(sampler.samples.length, 0);
});

test('阻尼惯性滑行 16ms 步进、总时长 <= 220ms、速度单调衰减', () => {
  const plan = physics.createGlide({ x: 200, y: 200, vx: 1.2, vy: 0.6, ...SIZE, area: AREA });
  assert.ok(plan.duration <= 220);
  assert.equal(plan.frames.length, 13);
  plan.frames.forEach((frame, index) => {
    assert.equal(frame.at, (index + 1) * 16);
  });

  const speeds = plan.frames.map((frame) => Math.hypot(frame.vx, frame.vy));
  for (let i = 1; i < speeds.length; i += 1) {
    assert.ok(speeds[i] <= speeds[i - 1] + 1e-9, `speed must not grow at frame ${i}`);
  }
  // 阻尼让位移逐步收敛，最后一帧位移明显小于第一帧
  const firstStep = Math.hypot(plan.frames[0].x - 200, plan.frames[0].y - 200);
  const last = plan.frames[plan.frames.length - 1];
  const prev = plan.frames[plan.frames.length - 2];
  const lastStep = Math.hypot(last.x - prev.x, last.y - prev.y);
  assert.ok(lastStep < firstStep);

  // 慢速释放不会产生无效帧
  const still = physics.createGlide({ x: 300, y: 300, vx: 0, vy: 0, ...SIZE, area: AREA });
  assert.equal(still.frames.length, 1);
  assert.equal(still.frames[0].x, 300);
});

test('多屏工作区边界轻弹并严格钳制不越界', () => {
  const area = { x: -1920, y: -100, width: 1920, height: 1000 };
  const plan = physics.createGlide({
    x: -400,
    y: 400,
    vx: -30,
    vy: -18,
    ...SIZE,
    area,
  });
  assert.equal(plan.bounced, true);
  assert.ok(plan.duration <= 220);

  const minX = area.x;
  const maxX = area.x + area.width - SIZE.width;
  const minY = area.y;
  const maxY = area.y + area.height - SIZE.height;
  for (const frame of plan.frames) {
    assert.ok(frame.x >= minX && frame.x <= maxX, `x ${frame.x} out of [${minX},${maxX}]`);
    assert.ok(frame.y >= minY && frame.y <= maxY, `y ${frame.y} out of [${minY},${maxY}]`);
  }
  // 回弹表现为某帧落在边缘内侧、且该轴速度反向
  const bounced = plan.frames.filter((frame) => frame.bounced);
  assert.ok(bounced.length > 0);
  assert.ok(bounced.some((frame) => frame.vx >= 0), 'horizontal velocity should flip inward');
  assert.ok(bounced.some((frame) => frame.vy >= 0), 'vertical velocity should flip inward');
  assert.ok(bounced.every((frame) => frame.x > minX || frame.y > minY));

  // 起始位置在工作区外时也被拉回
  const rescued = physics.createGlide({ x: -5000, y: 5000, vx: 0, vy: 0, ...SIZE, area });
  assert.ok(rescued.frames[0].x >= minX && rescued.frames[0].x <= maxX);
  assert.ok(rescued.frames[0].y >= minY && rescued.frames[0].y <= maxY);

  const clamped = physics.clampWindow(-5000, 5000, SIZE.width, SIZE.height, area);
  assert.deepEqual(clamped, { x: area.x, y: area.y + area.height - SIZE.height, clampedX: true, clampedY: true });
});

test('甩动眩晕阈值判定', () => {
  assert.ok(physics.DIZZY.minSpeed > 0);
  assert.equal(physics.isDizzyRelease(2, 0), true);
  assert.equal(physics.isDizzyRelease(0, -2), true);
  assert.equal(physics.isDizzyRelease(0.3, 0.4), false);
  assert.equal(physics.isDizzyRelease(1, 1), false); // 1.414 < 1.55
  assert.equal(physics.isDizzyRelease(1.1, 1.1), true); // 1.556 >= 1.55
  assert.equal(physics.isDizzyRelease(0, physics.DIZZY.minSpeed), true);
  assert.equal(physics.isDizzyRelease(Number.NaN, Number.NaN), false);
});