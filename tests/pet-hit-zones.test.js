'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zones = require('../renderer/pet-hit-zones');

const at = (x, y) => zones.svgToLocal({ x, y });

test('局部布局与 SVG 视图坐标换算保持角色中心对齐', () => {
  const centre = zones.svgToLocal({ x: 140, y: 186 });
  assert.ok(Math.abs(centre.x - 44) < 1e-9);
  assert.ok(Math.abs(centre.y - 87) < 0.1);

  for (const svg of [
    { x: 69, y: 55 },
    { x: 197, y: 143 },
    { x: 140, y: 30 },
    { x: 0, y: 0 },
  ]) {
    const back = zones.localToSvg(zones.svgToLocal(svg));
    assert.ok(Math.abs(back.x - svg.x) < 1e-9);
    assert.ok(Math.abs(back.y - svg.y) < 1e-9);
  }
  // 88 x 120 场景里 .pet-svg 贴底 87px
  assert.equal(zones.LAYOUT.svg.top + zones.LAYOUT.svg.viewHeight, 120);
  assert.ok(Math.abs(zones.LAYOUT.svg.scale * zones.LAYOUT.svg.height - zones.LAYOUT.svg.viewHeight) < 1e-9);
});

test('5 部位热区几何命中精确且互不串味', () => {
  assert.equal(zones.hitPart(at(140, 30)), 'antenna');
  assert.equal(zones.hitPart(at(133, 22)), 'antenna');
  assert.equal(zones.hitPart(at(147, 60)), 'antenna');

  assert.equal(zones.hitPart(at(140, 109)), 'face');
  assert.equal(zones.hitPart(at(90, 80)), 'face');
  assert.equal(zones.hitPart(at(190, 138)), 'face');

  assert.equal(zones.hitPart(at(140, 65)), 'head');
  assert.equal(zones.hitPart(at(100, 70)), 'head');

  assert.equal(zones.hitPart(at(140, 196)), 'core');
  assert.equal(zones.hitPart(at(140, 170)), 'core');

  assert.equal(zones.hitPart(at(79, 214)), 'arm');
  assert.equal(zones.hitPartDetail(at(79, 214)).side, 'L');
  assert.equal(zones.hitPart(at(201, 214)), 'arm');
  assert.equal(zones.hitPartDetail(at(201, 214)).side, 'R');

  assert.equal(zones.hitPart(at(110, 230)), 'body');
  assert.equal(zones.hitPart(at(170, 232)), 'body');

  // 天线顶端以上、悬浮底座、场景空白都不是部位
  assert.equal(zones.hitPart(at(140, 8)), null);
  assert.equal(zones.hitPart(at(140, 250)), null);
  assert.equal(zones.hitPart(at(10, 10)), null);
  assert.equal(zones.hitPart(null), null);
  assert.equal(zones.hitPart({ x: Number.NaN, y: 40 }), null);

  const detail = zones.hitPartDetail(at(140, 109));
  assert.equal(detail.part, 'face');
  assert.equal(detail.side, null);
  assert.deepEqual(zones.PART_ORDER, ['antenna', 'face', 'head', 'arm', 'core', 'body']);
  for (const part of zones.PART_ORDER) assert.ok(zones.PART_LABELS[part]);
  assert.equal(zones.PART_LABELS.face, '面罩');
});

test('insideBody 与旧椭圆命中完全兼容', () => {
  const legacy = (p) => {
    const nx = (p.x - 44) / 25.5;
    const ny = (p.y - 87) / 27.5;
    return nx * nx + ny * ny <= 1;
  };
  let checked = 0;
  for (let x = -12; x <= 100; x += 3.7) {
    for (let y = -12; y <= 132; y += 3.1) {
      assert.equal(zones.insideBody({ x, y }), legacy({ x, y }));
      checked += 1;
    }
  }
  assert.ok(checked > 1200);
  assert.equal(zones.insideBody({ x: 44, y: 87 }), true);
  assert.equal(zones.insideBody({ x: 44, y: 87 + 27.4 }), true);
  assert.equal(zones.insideBody({ x: 44, y: 87 + 27.6 }), false);
  assert.equal(zones.insideBody(null), false);

  // 身体与核心热区都落在旧版可点击椭圆内，保证不破坏既有命中口径
  const bodyPoints = [
    [104, 159],
    [176, 159],
    [186, 214],
    [168, 241],
    [112, 241],
    [94, 214],
    [140, 196],
    [110, 170],
    [170, 170],
    [180, 215],
    [165, 238],
    [115, 238],
    [100, 215],
  ];
  for (const [x, y] of bodyPoints) {
    const local = at(x, y);
    assert.ok(zones.insideBody(local), `svg ${x},${y} should stay inside legacy ellipse`);
  }
  // 顶点用内缩采样点验证分区，避免落在多边形边线上的浮点抖动
  for (const [x, y] of bodyPoints.slice(7)) {
    assert.ok(['body', 'core'].includes(zones.hitPart(at(x, y))), `svg ${x},${y} should hit body/core`);
  }
});