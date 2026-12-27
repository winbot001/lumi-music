'use strict';

// Generates the eight demo cover artworks used by the online / library views.
// Run with: node tools/make-covers.js

const fs = require('node:fs');
const path = require('node:path');

const OUT = path.join(__dirname, '..', 'assets', 'covers');

const palettes = [
  ['#2b1f3d', '#6c4f9b', '#ffb7c9'],
  ['#3a2230', '#9c5f7a', '#ffd4b0'],
  ['#14243a', '#3f6f9c', '#9fe0e6'],
  ['#33280f', '#a8823f', '#ffe6a6'],
  ['#241336', '#7c4d9e', '#d9b3ff'],
  ['#0f2f2b', '#3f7c72', '#b9f0df'],
  ['#2c1616', '#9a4a3f', '#ffc9a3'],
  ['#182036', '#4a5c8f', '#bcd0ff'],
];

function cover(i) {
  const [bg, mid, glow] = palettes[i];
  const variant = i % 4;

  const art = [
    // 0 · rising sun over a horizon
    `<circle cx="256" cy="238" r="92" fill="url(#g${i})" opacity=".95"/>
     <circle cx="256" cy="238" r="52" fill="${glow}" opacity=".55"/>
     <g stroke="${glow}" stroke-opacity=".5" stroke-width="2" fill="none">
       <path d="M256 92v26M386 238h-26M126 238h-26M348 146l-18 18M164 146l18 18"/>
     </g>`,
    // 1 · concentric ripples
    `<g fill="none" stroke="${glow}" stroke-opacity=".55" stroke-width="2.4">
       <circle cx="256" cy="256" r="168"/><circle cx="256" cy="256" r="132"/>
       <circle cx="256" cy="256" r="96"/><circle cx="256" cy="256" r="60"/>
     </g>
     <circle cx="256" cy="256" r="30" fill="${glow}" opacity=".8"/>`,
    // 2 · moon and dotted sky
    `<circle cx="316" cy="182" r="74" fill="${glow}" opacity=".85"/>
     <circle cx="292" cy="164" r="62" fill="${mid}" opacity=".9"/>
     <g fill="${glow}" opacity=".8">
       <circle cx="132" cy="128" r="3.4"/><circle cx="182" cy="218" r="2.6"/>
       <circle cx="368" cy="326" r="3"/><circle cx="112" cy="298" r="2.4"/>
       <circle cx="240" cy="76" r="2.2"/><circle cx="404" cy="128" r="2"/>
     </g>`,
    // 3 · soft waves
    `<g fill="none" stroke="${glow}" stroke-opacity=".72" stroke-width="3.2" stroke-linecap="round">
       <path d="M56 196q52-46 104 0t104 0 104 0"/>
       <path d="M56 250q52-46 104 0t104 0 104 0" opacity=".7"/>
       <path d="M56 304q52-46 104 0t104 0 104 0" opacity=".45"/>
       <path d="M56 358q52-46 104 0t104 0 104 0" opacity=".25"/>
     </g>`,
  ][variant];

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="Demo cover ${i + 1}">
  <defs>
    <linearGradient id="bg${i}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${bg}"/>
      <stop offset="0.6" stop-color="${mid}"/>
      <stop offset="1" stop-color="${bg}"/>
    </linearGradient>
    <radialGradient id="g${i}" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="${glow}" stop-opacity=".95"/>
      <stop offset="1" stop-color="${glow}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="vig${i}" cx="0.5" cy="0.45" r="0.75">
      <stop offset="0.55" stop-color="#000" stop-opacity="0"/>
      <stop offset="1" stop-color="#000" stop-opacity=".38"/>
    </radialGradient>
  </defs>
  <rect width="512" height="512" fill="url(#bg${i})"/>
  ${art}
  <rect width="512" height="512" fill="url(#vig${i})"/>
</svg>
`;
}

fs.mkdirSync(OUT, { recursive: true });
palettes.forEach((_, i) => {
  const file = path.join(OUT, `demo-${i + 1}.svg`);
  fs.writeFileSync(file, cover(i), 'utf8');
  console.log('wrote', path.relative(path.join(__dirname, '..'), file));
});
