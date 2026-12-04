'use strict';

// Draws the app / tray icons into PNG files using only Node built-ins.
// Run with: node tools/make-icon.js

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const OUT = path.join(__dirname, '..', 'assets');

// ---------------------------------------------------------------- PNG writer

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------- painter

function makeCanvas(size) {
  return { size, data: Buffer.alloc(size * size * 4) };
}

function blend(canvas, x, y, r, g, b, a) {
  if (a <= 0 || x < 0 || y < 0 || x >= canvas.size || y >= canvas.size) return;
  const i = (y * canvas.size + x) * 4;
  const d = canvas.data;
  const src = Math.min(1, a);
  const dstA = d[i + 3] / 255;
  const outA = src + dstA * (1 - src);
  if (outA <= 0) return;
  d[i] = Math.round((r * src + d[i] * dstA * (1 - src)) / outA);
  d[i + 1] = Math.round((g * src + d[i + 1] * dstA * (1 - src)) / outA);
  d[i + 2] = Math.round((b * src + d[i + 2] * dstA * (1 - src)) / outA);
  d[i + 3] = Math.round(outA * 255);
}

// 4x supersampling keeps the curved silhouettes smooth without a canvas lib
function paintShape(canvas, color, inside, clip) {
  const { size } = canvas;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (clip && !clip((x + 0.5) / size, (y + 0.5) / size)) continue;
      let hit = 0;
      for (let sy = 0; sy < 2; sy += 1) {
        for (let sx = 0; sx < 2; sx += 1) {
          const px = (x + (sx + 0.5) / 2) / size;
          const py = (y + (sy + 0.5) / 2) / size;
          if (clip && !clip(px, py)) continue;
          if (inside(px, py)) hit += 1;
        }
      }
      if (!hit) continue;
      const c = typeof color === 'function' ? color((x + 0.5) / size, (y + 0.5) / size) : color;
      blend(canvas, x, y, c[0], c[1], c[2], c[3] * (hit / 4));
    }
  }
}

function circle(cx, cy, r) {
  return (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= r * r;
  };
}

function ellipse(cx, cy, rx, ry) {
  return (x, y) => {
    const dx = (x - cx) / rx;
    const dy = (y - cy) / ry;
    return dx * dx + dy * dy <= 1;
  };
}

function triangle(ax, ay, bx, by, cx, cy) {
  const sign = (px, py, qx, qy, rx, ry) => (px - rx) * (qy - ry) - (qx - rx) * (py - ry);
  return (x, y) => {
    const d1 = sign(x, y, ax, ay, bx, by);
    const d2 = sign(x, y, bx, by, cx, cy);
    const d3 = sign(x, y, cx, cy, ax, ay);
    const neg = d1 < 0 || d2 < 0 || d3 < 0;
    const pos = d1 > 0 || d2 > 0 || d3 > 0;
    return !(neg && pos);
  };
}

function roundedRect(x0, y0, x1, y1, r) {
  const cy0 = y0 + r;
  const cy1 = y1 - r;
  const cx0 = x0 + r;
  const cx1 = x1 - r;
  return (x, y) => {
    if (x < x0 || x > x1 || y < y0 || y > y1) return false;
    const cx = Math.min(Math.max(x, cx0), cx1);
    const cy = Math.min(Math.max(y, cy0), cy1);
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= r * r;
  };
}

function ring(cx, cy, r0, r1) {
  return (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    const d2 = dx * dx + dy * dy;
    return d2 >= r0 * r0 && d2 <= r1 * r1;
  };
}

// ---------------------------------------------------------------- artwork

function drawIcon(size, transparent) {
  const canvas = makeCanvas(size);

  if (!transparent) {
    // macOS-style rounded square with a cool graphite-to-cyan glow.
    const tile = roundedRect(0.045, 0.045, 0.955, 0.955, 0.225);
    paintShape(
      canvas,
      (x, y) => {
        const t = Math.min(1, Math.max(0, x * 0.42 + y * 0.58));
        return [Math.round(19 - t * 7), Math.round(34 + t * 22), Math.round(48 + t * 30), 1];
      },
      tile
    );
    paintShape(canvas, [99, 238, 244, 0.12], circle(0.75, 0.25, 0.34), tile);
    paintShape(canvas, [255, 255, 255, 0.08], circle(0.24, 0.18, 0.26), tile);
  }

  const shell = (x, y) => {
    const t = Math.min(1, Math.max(0, (y - 0.16) / 0.74));
    return [
      Math.round(250 - t * 31),
      Math.round(253 - t * 28),
      Math.round(255 - t * 23),
      1,
    ];
  };
  const cyan = (x, y) => {
    const t = Math.min(1, Math.max(0, (y - 0.35) / 0.3));
    return [Math.round(189 - t * 104), Math.round(255 - t * 31), Math.round(255 - t * 26), 1];
  };
  const visor = (x, y) => {
    const t = Math.min(1, Math.max(0, (x * 0.35 + y * 0.65 - 0.32) / 0.36));
    return [Math.round(49 - t * 31), Math.round(61 - t * 40), Math.round(72 - t * 47), 1];
  };
  const layout = transparent
    ? {
        body: [0.31, 0.63, 0.69, 0.91, 0.13],
        neck: [0.43, 0.62, 0.57, 0.72, 0.035],
        head: [0.12, 0.19, 0.88, 0.7, 0.18],
        visor: [0.205, 0.31, 0.795, 0.62, 0.115],
        eyeLeft: [0.345, 0.395, 0.415, 0.585, 0.035],
        eyeRight: [0.585, 0.395, 0.655, 0.585, 0.035],
        core: [0.455, 0.72, 0.545, 0.81, 0.045],
        antennaTip: [0.5, 0.055, 0.047],
        earY: [0.34, 0.59],
      }
    : {
        body: [0.34, 0.65, 0.66, 0.89, 0.12],
        neck: [0.44, 0.63, 0.56, 0.72, 0.033],
        head: [0.18, 0.22, 0.82, 0.7, 0.165],
        visor: [0.255, 0.33, 0.745, 0.62, 0.105],
        eyeLeft: [0.375, 0.405, 0.435, 0.585, 0.03],
        eyeRight: [0.565, 0.405, 0.625, 0.585, 0.03],
        core: [0.46, 0.725, 0.54, 0.81, 0.04],
        antennaTip: [0.5, 0.085, 0.044],
        earY: [0.36, 0.6],
      };

  const [bodyX0, bodyY0, bodyX1, bodyY1, bodyR] = layout.body;
  const [neckX0, neckY0, neckX1, neckY1, neckR] = layout.neck;
  const [headX0, headY0, headX1, headY1, headR] = layout.head;
  const [visorX0, visorY0, visorX1, visorY1, visorR] = layout.visor;
  const [leftX0, leftY0, leftX1, leftY1, eyeR] = layout.eyeLeft;
  const [rightX0, rightY0, rightX1, rightY1] = layout.eyeRight;
  const [coreX0, coreY0, coreX1, coreY1, coreR] = layout.core;
  const [tipX, tipY, tipR] = layout.antennaTip;
  const [earY0, earY1] = layout.earY;

  // Small torso and neck make the icon read as Lumi's robot even at taskbar size.
  paintShape(canvas, [43, 57, 68, 1], roundedRect(bodyX0, bodyY0, bodyX1, bodyY1, bodyR));
  paintShape(canvas, shell, roundedRect(bodyX0 + 0.018, bodyY0 + 0.014, bodyX1 - 0.018, bodyY1 - 0.028, bodyR * 0.76));
  paintShape(canvas, [43, 57, 68, 1], roundedRect(neckX0, neckY0, neckX1, neckY1, neckR));

  // Antenna mast, capsule and cyan beacon.
  paintShape(canvas, [82, 99, 113, 1], roundedRect(0.48, tipY + 0.075, 0.52, headY0 + 0.015, 0.018));
  paintShape(canvas, [38, 51, 62, 1], roundedRect(tipX - 0.052, tipY - 0.035, tipX + 0.052, tipY + 0.069, 0.036));
  paintShape(canvas, shell, roundedRect(tipX - 0.039, tipY - 0.023, tipX + 0.039, tipY + 0.052, 0.028));
  paintShape(canvas, [111, 247, 248, 1], circle(tipX, tipY + 0.013, tipR));
  paintShape(canvas, [236, 255, 255, 1], circle(tipX - 0.008, tipY + 0.005, tipR * 0.34));

  // Side sensor pods.
  paintShape(canvas, [31, 43, 53, 1], roundedRect(headX0 - 0.07, earY0, headX0 + 0.018, earY1, 0.038));
  paintShape(canvas, [31, 43, 53, 1], roundedRect(headX1 - 0.018, earY0, headX1 + 0.07, earY1, 0.038));
  paintShape(canvas, shell, roundedRect(headX0 - 0.052, earY0 + 0.013, headX0 + 0.006, earY1 - 0.013, 0.027));
  paintShape(canvas, shell, roundedRect(headX1 - 0.006, earY0 + 0.013, headX1 + 0.052, earY1 - 0.013, 0.027));
  paintShape(canvas, [89, 239, 243, 1], circle(headX0 - 0.027, (earY0 + earY1) / 2, 0.014));
  paintShape(canvas, [89, 239, 243, 1], circle(headX1 + 0.027, (earY0 + earY1) / 2, 0.014));

  // Rounded silver head with a dark rim so the transparent tray icon works on
  // both light and dark Windows taskbars.
  paintShape(canvas, [11, 24, 34, 1], roundedRect(headX0 - 0.018, headY0 + 0.006, headX1 + 0.018, headY1 + 0.018, headR + 0.012));
  paintShape(canvas, shell, roundedRect(headX0, headY0, headX1, headY1, headR));
  paintShape(canvas, [255, 255, 255, 0.62], roundedRect(headX0 + 0.04, headY0 + 0.035, headX1 - 0.08, headY0 + 0.065, 0.014));
  paintShape(canvas, [56, 73, 86, 0.24], roundedRect(headX1 - 0.09, headY1 - 0.05, headX1 - 0.035, headY1 - 0.025, 0.012));

  // Visor and the two signature cyan vertical eye bars.
  paintShape(canvas, [7, 13, 18, 1], roundedRect(visorX0 - 0.009, visorY0 - 0.009, visorX1 + 0.009, visorY1 + 0.009, visorR + 0.009));
  paintShape(canvas, visor, roundedRect(visorX0, visorY0, visorX1, visorY1, visorR));
  paintShape(canvas, [143, 230, 236, 0.17], roundedRect(visorX0 + 0.02, visorY0 + 0.014, visorX1 - 0.025, visorY0 + 0.034, 0.01));
  paintShape(canvas, [13, 239, 247, 0.22], roundedRect(leftX0 - 0.011, leftY0 - 0.011, leftX1 + 0.011, leftY1 + 0.011, eyeR + 0.011));
  paintShape(canvas, [13, 239, 247, 0.22], roundedRect(rightX0 - 0.011, rightY0 - 0.011, rightX1 + 0.011, rightY1 + 0.011, eyeR + 0.011));
  paintShape(canvas, cyan, roundedRect(leftX0, leftY0, leftX1, leftY1, eyeR));
  paintShape(canvas, cyan, roundedRect(rightX0, rightY0, rightX1, rightY1, eyeR));
  paintShape(canvas, [246, 255, 255, 0.95], roundedRect(leftX0 + 0.009, leftY0 + 0.014, leftX0 + 0.018, leftY1 - 0.025, 0.005));
  paintShape(canvas, [246, 255, 255, 0.95], roundedRect(rightX0 + 0.009, rightY0 + 0.014, rightX0 + 0.018, rightY1 - 0.025, 0.005));

  // Chest light echoes the robot's music-reactive core.
  paintShape(canvas, [31, 43, 53, 1], roundedRect(coreX0 - 0.012, coreY0 - 0.012, coreX1 + 0.012, coreY1 + 0.012, coreR + 0.012));
  paintShape(canvas, [14, 29, 38, 1], roundedRect(coreX0, coreY0, coreX1, coreY1, coreR));
  paintShape(canvas, [87, 239, 243, 1], circle((coreX0 + coreX1) / 2, (coreY0 + coreY1) / 2, coreR * 0.62));
  paintShape(canvas, [224, 255, 255, 1], circle((coreX0 + coreX1) / 2 - 0.006, (coreY0 + coreY1) / 2 - 0.006, coreR * 0.22));

  return canvas;
}

fs.mkdirSync(OUT, { recursive: true });

const big = drawIcon(512, false);
fs.writeFileSync(path.join(OUT, 'icon.png'), encodePng(512, 512, big.data));

const small = drawIcon(64, false);
fs.writeFileSync(path.join(OUT, 'icon-64.png'), encodePng(64, 64, small.data));

const tray = drawIcon(64, true);
fs.writeFileSync(path.join(OUT, 'tray.png'), encodePng(64, 64, tray.data));

console.log('wrote assets/icon.png, assets/icon-64.png, assets/tray.png');
