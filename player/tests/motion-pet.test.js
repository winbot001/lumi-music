'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const videoApi = require('../renderer/pet-video-actions');
const { MOODS } = require('../renderer/pet-motion-library');
const { face } = require('../renderer/pet-performance-v2');

const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const html = read('renderer/pet.html');
const css = read('renderer/pet-motion-fx.css');
const controller = read('renderer/pet.js');
const flat = s => s.replace(/>\s+</g, '><').trim();

test('all 16 existing moods select distinct editable visor groups, leaving mouth and eye rig independent', () => {
  const marks = read('art/pet/visor-marks.svg');
  assert.equal(MOODS.length, 16);
  assert.deepEqual(Object.keys(face).sort(), [...MOODS].sort());
  assert.equal((html.match(/<g data-mood="/g) || []).length, MOODS.length);
  for (const mood of MOODS) {
    const svg = marks.match(new RegExp('<g data-mood="' + mood + '"[\\s\\S]*?</g>'));
    assert.ok(svg, mood);
    assert.ok(flat(html).includes(flat(svg[0])), mood);
    assert.ok(css.includes('body.mood-' + mood + ' .pet-face-fx > [data-mood="' + mood + '"]'));
  }
  const fxStart = html.indexOf('<g class="pet-face-fx"');
  assert.ok(fxStart > html.indexOf('id="headLook"') && fxStart < html.indexOf('class="expression-lights"'));
  assert.match(css, /\.voice-mouth-active,\.speaking/);
});

test('all four eight-second action families share geometry with their editable vector sheet and sit above the video', () => {
  const sheet = read('art/pet/stage-accents.svg');
  const layer = html.indexOf('<svg class="pet-stage-fx"');
  assert.ok(layer > html.indexOf('<video id="petActionVideo"') && layer < html.indexOf('class="lean-layer"'));
  assert.equal(Object.values(videoApi.actions).flat().length, 6);
  const sections = sheet.split(/<g id="clip-/).slice(1);
  assert.equal(sections.length, Object.keys(videoApi.actions).length);
  for (const key of Object.keys(videoApi.actions)) {
    const section = sections.find(group => group.startsWith(key + '"'));
    assert.ok(section);
    const svg = section.slice(section.indexOf('<g data-act'), section.lastIndexOf('</g>'));
    assert.ok(flat(html).includes(flat(svg)), key);
    assert.ok(css.includes('body[data-video-action="' + key + '"] .pet-stage-fx > [data-act="' + key + '"]'));
  }
  assert.match(css, /body\.video-action-active \.pet-stage-fx \{ display: block/);
});

test('a late clip cannot start or clear a replacement accent, even if its media callbacks arrive out of order', () => {
  const classes = new Set();
  const body = { classList:{ add:c=>classes.add(c), remove:c=>classes.delete(c) }, dataset:{} };
  const video = { play(){}, pause(){}, load(){}, removeAttribute(){} };
  const player = videoApi.createPlayer({ body, video, setTimer:()=>1, clearTimer:()=>{} });
  const play = action => player.trigger({kind:'manual',action});
  const visible = () => classes.has('video-action-active') && body.dataset.videoAction;
  for (const [family, clips] of Object.entries(videoApi.actions)) {
    for (const clip of clips) {
      play(family);
      assert.equal(visible(), false);
      video.onplaying();
      assert.equal(visible(), family);
      assert.equal(player.getState().clip, clip);
      video.onended();
      assert.equal(visible(), false);
    }
  }
  play('dance');
  const latePlay = video.onplaying;
  const lateEnd = video.onended;
  play('sword_flight');
  latePlay();
  assert.equal(visible(), false);
  video.onplaying();
  lateEnd();
  assert.equal(visible(), 'sword_flight');
  video.onerror();
  assert.equal(visible(), false);
});

test('stage marks follow visibility and quiet modes and add no timers, sound or pointer interception', () => {
  assert.match(controller, /classList\.toggle\('pet-fx-quiet', on\)/);
  assert.ok(html.includes('href="pet-motion-fx.css"'));
  assert.match(css, /pointer-events: none/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.pet-stage-fx \{ display: none/);
  for (const state of ['motion-hidden','motion-paused','presence-asleep','dragging','pet-fx-quiet','night-mode','sleeping']) {
    assert.ok(css.includes('.' + state));
  }
  assert.doesNotMatch(css, /\bfilter\s*:|@import/);
  assert.doesNotMatch(html.slice(html.indexOf('<svg class="pet-stage-fx"'), html.indexOf('class="lean-layer"')), /<audio|<video|<script|<image|<animate/i);
});

test('offline pet preview stays aligned with the renderer, with no host integration or controls', () => {
  const { buildPreview } = require('../tools/motion-pet-preview.cjs');
  const page = read('preview/motion-pet.html').replace(/\r\n/g, '\n');
  assert.equal(page, buildPreview(), 'Regenerate with node tools/motion-pet-preview.cjs');
  assert.doesNotMatch(page, /<button|role="button"|src="[^"]*\/(pet|pet-speech|pet-sfx|voice-output)\.js"/);
  const script = read('preview/motion-pet.js');
  assert.match(script, /event\.source !== window\.parent/);
  assert.match(script, /library\.MOODS\.includes\(lumiMood\)/);
  assert.match(script, /clips\.isAction\(lumiAction\)/);
});
