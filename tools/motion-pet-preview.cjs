'use strict';

// Rebuild the offline stage from the production SVG. No Electron bridge or controller.
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');

function buildPreview() {
  const html = fs.readFileSync(path.join(root, 'renderer/pet.html'), 'utf8').replace(/\r\n/g, '\n');
  const start = html.indexOf('<div class="scene" id="scene">');
  const end = html.indexOf('<div id="petControls"',start);
  if (start < 0 || end <= start) throw Error('Could not find the production pet scene');
  const scene = html.slice(start, end).trim()
    .replace(/<div\s+class="pet-wrap"\s+id="petWrap"[^>]*>/, '<div class="pet-wrap" id="petWrap">');
  if (!scene.includes('id="petActionVideo"') || !scene.includes('class="pet-stage-fx"')
      || !scene.includes('class="pet-face-fx"') || /<(script|button|iframe)\b|role="button"/i.test(scene)) {
    throw Error('Unexpected production pet markup');
  }
  const css = ['pet', 'pet-performance-v2', 'pet-motion-fx'];
  const scripts = ['pet-motion-library', 'pet-performance-v2', 'pet-performance-face',
    'pet-director', 'pet-motion', 'pet-video-actions'];
  return [
    '<!doctype html>',
    '<!-- Generated from renderer/pet.html by node tools/motion-pet-preview.cjs -->',
    '<html lang="zh-CN">',
    '  <head>',
    '    <meta charset="utf-8">',
    '    <meta name="viewport" content="width=device-width, initial-scale=1">',
    '    <meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'self\' file: \'unsafe-inline\'; script-src \'self\' file:; img-src \'self\' file: data:; media-src \'self\' file:">',
    '    <title>Lumi 表情与动作预览</title>',
    ...css.map(file => '    <link rel="stylesheet" href="../renderer/' + file + '.css">'),
    '    <link rel="stylesheet" href="motion-pet.css">',
    '  </head>',
    '  <body class="awake">',
    '    ' + scene,
    ...scripts.map(file => '    <script src="../renderer/' + file + '.js"></script>'),
    '    <script src="motion-pet.js"></script>',
    '  </body>',
    '</html>',
    ''
  ].join('\n');
}

if (require.main === module) {
  fs.writeFileSync(path.join(root, 'preview/motion-pet.html'), buildPreview());
}
module.exports = { buildPreview };
