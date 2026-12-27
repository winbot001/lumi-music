'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createFocusTimer } = require('../lib/focus.js');
const source = (name) => fs.readFileSync(path.join(__dirname, '../renderer', name), 'utf8');

// Only the DOM surface used by these controllers. No clock, media, profile or IPC.
function element(id = '') {
  const classes = new Set();
  const attrs = new Map();
  const listeners = new Map();
  return {
    id, dataset: {}, textContent: '', children: [],
    classList: {
      contains: (c) => classes.has(c), add: (c) => classes.add(c), remove: (c) => classes.delete(c),
      toggle: (c, on) => on ? classes.add(c) : classes.delete(c),
    },
    style: { setProperty: (k, v) => attrs.set(k, v) },
    setAttribute: (k, v) => attrs.set(k, v),
    getAttribute: (k) => attrs.get(k),
    addEventListener: (k, fn) => listeners.set(k, fn),
    emit: (k) => listeners.get(k)?.(),
    appendChild(child) {
      this.children.push(child);
      child.remove = () => { this.children = this.children.filter((x) => x !== child); };
    },
  };
}

function fixture(desktop = false) {
  const settings = element(), timer = element('btnFocusCapsule'), dial = element(), rays = element();
  timer.querySelector = () => ({
    insertAdjacentHTML() {},
    querySelector: (s) => s === '.lm-dial-rays' ? rays : dial,
  });
  const shell = element('lyricsShell'), box = element('lyricsBox'), current = element('lyricsCurrent');
  shell.querySelector = () => box;
  const nodes = desktop ? [shell, current, element('lyricsNext'), element('lyricsMeta')] : [timer];
  const doc = Object.assign(element(), {
    body: element(), documentElement: element(), createElement: () => element(),
    getElementById: (id) => nodes.find((item) => item.id === id),
    querySelector: () => desktop ? null : settings,
  });
  const media = Object.assign(element(), { matches: false });
  const audio = element(), bridge = {};
  const window = {
    matchMedia: () => media,
    lumi: {
      onLyricsLine: (fn) => { bridge.line = fn; },
      onLyricsChanged: (fn) => { bridge.changed = fn; },
      lyricsGetState: () => new Promise((resolve) => { bridge.init = resolve; }),
    },
  };
  const context = vm.createContext({ window, document: doc, audio });
  vm.runInContext(source('motion-focus-lyrics.js'), context);
  if (desktop) vm.runInContext(source('lyrics.js'), context);
  return { motion: window.LumiFocusLyrics, settings, timer, dial, rays, doc, audio, box, current, media, bridge };
}

test('真实番茄钟快照驱动进度，暂停冻结，进入休息的完成事件只绽放一次', () => {
  const { motion, timer, settings, rays, dial } = fixture();
  let now = 100_000;
  const clock = createFocusTimer({ now: () => now });
  motion.focus(clock.start({ minutes: 1, now }));
  now += 15_000;
  motion.focus(clock.getSnapshot(now));
  assert.equal(dial.getAttribute('stroke-dashoffset'), '75.000');
  assert.equal(settings.getAttribute('--lm-elapsed'), '0.25');
  motion.focus(clock.pause(now));
  now += 20_000;
  motion.focus(clock.getSnapshot(now));
  assert.equal(timer.dataset.lmTimer, 'paused');
  assert.equal(dial.getAttribute('stroke-dashoffset'), '75.000');
  motion.focus(clock.resume(now));
  now += 45_000;
  const { events } = clock.tick(now);
  assert.ok(events.some((ev) => ev.type === 'focus-complete'));
  const done = { ...clock.getSnapshot(now), event: 'complete' };
  assert.equal(done.phase, 'breaking');
  motion.focus(done);
  assert.ok(timer.classList.contains('lm-focus-bloom'));
  assert.equal(dial.getAttribute('stroke-dashoffset'), '100.000');
  rays.emit('animationend');
  motion.focus(done);
  assert.ok(!timer.classList.contains('lm-focus-bloom'));
});

test('初始化、过期恢复、手动休息、停止、休息完成与减少动效不会误触发庆祝', () => {
  const { motion, timer, media, doc } = fixture();
  for (const [phase, event] of [
    ['completed', 'init'], ['completed', 'complete'], ['focusing', 'start'], ['breaking', 'break-start'],
    ['completed', 'break-complete'], ['focusing', 'start'], ['idle', 'stop'],
  ]) {
    motion.focus({ phase, event });
    assert.ok(!timer.classList.contains('lm-focus-bloom'));
  }
  for (const toggle of [() => { media.matches = true; }, () => { media.matches = false; doc.hidden = true; }]) {
    toggle();
    motion.focus({ phase: 'focusing' });
    motion.focus({ phase: 'completed', event: 'complete' });
    assert.ok(!timer.classList.contains('lm-focus-bloom'));
    assert.equal(timer.getAttribute('--lm-elapsed'), '1');
  }
});

test('主界面与沉浸歌词分开反馈，跳转清旧、暂停取消、离屏静止、隐藏后不补播', () => {
  const { motion, box, doc, media, audio } = fixture();
  const active = element(), immersive = element('immLyrics');
  active.textContent = '验收行';
  motion.line(box, active, 'fixture', 1, true);
  assert.equal(active.children.length, 1);
  const first = active.children[0];
  motion.line(box, active, 'fixture', 1, true);
  assert.equal(first, active.children[0]);
  motion.line(box, active, 'fixture', 2, true);
  assert.notEqual(first, active.children[0]);
  first.emit('animationcancel');
  assert.equal(active.children.length, 1);
  audio.emit('pause');
  assert.equal(active.children.length, 0);
  motion.line(immersive, active, 'fixture', 1, true);
  assert.equal(active.children.length, 0);
  doc.body.classList.add('immersive-open');
  motion.line(immersive, active, 'fixture', 2, true);
  assert.equal(active.children.length, 1);
  active.children[0].emit('animationend');
  assert.equal(active.children.length, 0);
  active.classList.add('is-offscreen');
  motion.line(immersive, active, 'fixture', 3, true);
  assert.equal(active.children.length, 0);
  active.classList.remove('is-offscreen');
  motion.line(immersive, active, 'fixture', 4, true);
  assert.equal(active.children.length, 1);
  doc.hidden = true;
  doc.emit('visibilitychange');
  assert.equal(active.children.length, 0);
  motion.line(immersive, active, 'fixture', 5, true);
  doc.hidden = false;
  doc.emit('visibilitychange');
  motion.line(immersive, active, 'fixture', 5, true);
  assert.equal(active.children.length, 0);
  media.matches = true;
  media.emit('change');
  motion.line(immersive, active, 'fixture', 6, true);
  assert.equal(active.children.length, 0);
});

test('桌面歌词处理双路推送、同字不同行、晚到初始化、暂停与无歌词占位', async () => {
  const { current, bridge, doc } = fixture(true);
  const frame = { title: '测试标题', line: '测试行', index: 1, playing: true };
  bridge.line(frame);
  const trace = current.children[0];
  assert.ok(trace);
  bridge.changed(frame);
  assert.equal(trace, current.children[0]);
  bridge.init({ ...frame, index: 0, line: '旧内容' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(current.textContent, '测试行');
  bridge.line({ ...frame, index: 2 });
  assert.equal(current.children.length, 1);
  assert.notEqual(trace, current.children[0]);
  bridge.changed({ ...frame, index: 2, playing: false });
  assert.equal(current.children.length, 0);
  bridge.line({ ...frame, index: -1, line: '' });
  assert.equal(current.textContent, '测试标题');
  bridge.changed({ fontScale: 1.2 });
  assert.ok(doc.body.classList.contains('nolyrics'));
  assert.equal(current.children.length, 0);
});
