'use strict';

/* ---------------------------------------------------------------
   Lumi · part hit zones (Phase 2)

   把桌宠从"一个椭圆整体"拆成 5 个可独立交互的部位：
   antenna / head / face / core / arm / body。

   坐标系说明
   - pet.js 的 hit-test 一直用 88 x 120 的原始场景布局（`.scene`）。
   - `.pet-svg` 高 87px 贴底（top=33），viewBox 280 x 300 以 meet 方式
     缩放到 88 x 87：scale = 87/300 = 0.29，内容宽 81.2，水平居中偏移 3.4。
   - 因此 local = svg * 0.29 + (3.4, 33)，角色中心 (44,87) 对应 SVG (140,186)。

   几何数据全部写 SVG 视图坐标（跟 pet.html 的锚点一致），
   纯函数 + 无 DOM，浏览器全局 LumiPetHitZones 与 Node module.exports 共用。
---------------------------------------------------------------*/

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LumiPetHitZones = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const LAYOUT = {
    width: 88,
    height: 120,
    svg: {
      width: 280,
      height: 300,
      viewWidth: 88,
      viewHeight: 87,
      top: 33,
      scale: 0.29,
      offsetX: 3.4,
    },
    // 旧版 insideBody 的椭圆（角色中心 + 半径），必须保持兼容。
    center: { x: 44, y: 87 },
    bodyRadius: { x: 25.5, y: 27.5 },
  };

  const PART_ORDER = ['antenna', 'face', 'head', 'arm', 'core', 'body'];

  const PART_LABELS = {
    antenna: '天线',
    head: '头部',
    face: '面罩',
    core: '胸口核心',
    arm: '手臂',
    body: '身体',
  };

  // 与 pet.html 中锚点对齐的 SVG 视图坐标几何。
  const ZONES = {
    // 天线：竖杆 x=140 y=41..59，顶端胶囊 x=132.5..147.5 y=21..42，再留 4px 余量。
    antenna: [{ type: 'rect', x1: 126, y1: 12, x2: 154, y2: 62 }],
    // 面罩玻璃：rect x=83 y=75 w=114 h=68。
    face: [{ type: 'rect', x1: 83, y1: 75, x2: 197, y2: 143 }],
    // 头部外壳：rect x=69 y=55 w=142 h=103 rx=35。
    head: [{ type: 'roundedRect', x: 69, y: 55, width: 142, height: 103, radius: 35 }],
    // 左右手臂：上臂/前臂/手掌的包络盒（含手臂回摆余量）。
    arm: [
      { type: 'rect', x1: 64, y1: 166, x2: 98, y2: 248, side: 'L' },
      { type: 'rect', x1: 182, y1: 166, x2: 216, y2: 248, side: 'R' },
    ],
    // 胸口核心：circle cx=140 cy=196 r=25 外扩 2px。
    core: [{ type: 'circle', cx: 140, cy: 196, r: 27 }],
    // 身体外壳轮廓（与 pet-motion-library 的 BODY_OUTLINE 一致）。
    body: [
      {
        type: 'polygon',
        points: [
          { x: 104, y: 159 },
          { x: 176, y: 159 },
          { x: 186, y: 214 },
          { x: 168, y: 241 },
          { x: 112, y: 241 },
          { x: 94, y: 214 },
        ],
      },
    ],
  };

  function svgToLocal(point) {
    const { scale, offsetX, top } = LAYOUT.svg;
    return { x: offsetX + point.x * scale, y: top + point.y * scale };
  }

  function localToSvg(point) {
    const { scale, offsetX, top } = LAYOUT.svg;
    return { x: (point.x - offsetX) / scale, y: (point.y - top) / scale };
  }

  // 旧版椭圆命中，保持 bit-for-bit 一致（applyHitTest / 睡眠判定都在用）。
  function insideBody(point) {
    if (!point) return false;
    const nx = (point.x - LAYOUT.center.x) / LAYOUT.bodyRadius.x;
    const ny = (point.y - LAYOUT.center.y) / LAYOUT.bodyRadius.y;
    return nx * nx + ny * ny <= 1;
  }

  function pointInRect(point, zone) {
    return point.x >= zone.x1 && point.x <= zone.x2 && point.y >= zone.y1 && point.y <= zone.y2;
  }

  function pointInCircle(point, zone) {
    return Math.hypot(point.x - zone.cx, point.y - zone.cy) <= zone.r;
  }

  function pointInRoundedRect(point, zone) {
    const left = zone.x + zone.radius;
    const right = zone.x + zone.width - zone.radius;
    const top = zone.y + zone.radius;
    const bottom = zone.y + zone.height - zone.radius;
    const cx = Math.min(Math.max(point.x, left), right);
    const cy = Math.min(Math.max(point.y, top), bottom);
    return Math.hypot(point.x - cx, point.y - cy) <= zone.radius;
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

  function zoneContains(point, zone) {
    switch (zone.type) {
      case 'rect':
        return pointInRect(point, zone);
      case 'circle':
        return pointInCircle(point, zone);
      case 'roundedRect':
        return pointInRoundedRect(point, zone);
      case 'polygon':
        return pointInPolygon(point, zone.points);
      default:
        return false;
    }
  }

  function hitPartSvg(svgPoint) {
    if (!svgPoint || !Number.isFinite(svgPoint.x) || !Number.isFinite(svgPoint.y)) return null;
    for (const part of PART_ORDER) {
      for (const zone of ZONES[part]) {
        if (zoneContains(svgPoint, zone)) return part;
      }
    }
    return null;
  }

  // 局部布局坐标（pet.js 的 local）→ 部位；未命中任何部位返回 null。
  function hitPart(localPoint) {
    if (!localPoint || !Number.isFinite(localPoint.x) || !Number.isFinite(localPoint.y)) return null;
    return hitPartSvg(localToSvg(localPoint));
  }

  // 带侧向信息：arm 返回 L/R，其余 side 为 null。
  function hitPartDetail(localPoint) {
    const svgPoint =
      localPoint && Number.isFinite(localPoint.x) && Number.isFinite(localPoint.y)
        ? localToSvg(localPoint)
        : null;
    const part = hitPartSvg(svgPoint);
    if (!part) return { part: null, side: null, svg: svgPoint };
    let side = null;
    if (part === 'arm' || part === 'head') {
      side = svgPoint.x < 140 ? 'L' : 'R';
    }
    return { part, side, svg: svgPoint };
  }

  return {
    LAYOUT,
    PART_ORDER,
    PART_LABELS,
    ZONES,
    svgToLocal,
    localToSvg,
    insideBody,
    hitPartSvg,
    hitPart,
    hitPartDetail,
  };
});