'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const lines = require('../renderer/pet-lines.js');

const REQUIRED_GROUPS = [
  'boot',
  'play_first',
  'track_change',
  'rapid_skip',
  'long_listen',
  'late_night',
  'idle_wake',
  'interact',
  'sulky_focus',
];

const REQUIRED_SUBS = {
  boot: ['morning', 'afternoon', 'evening', 'late_night'],
  interact: ['hover', 'head', 'antenna', 'core', 'arm', 'longpress', 'dizzy', 'stare_avoid'],
  focus: ['focus_start', 'focus_last5', 'focus_done'],
  play_first: ['natural', 'picked'],
  track_change: ['natural', 'picked'],
  long_listen: ['hour1', 'hour2'],
};

function assertClean(text, label) {
  assert.equal(typeof text, 'string', label + ' should render a string');
  assert.ok(text.length > 0, label + ' should not be empty');
  assert.doesNotMatch(text, /\{|\}/, label + ' left brace residue: ' + text);
  assert.doesNotMatch(text, /undefined|null|NaN/, label + ' leaked a placeholder: ' + text);
}

test('line bank ships at least 200 lines', () => {
  assert.ok(lines.TOTAL_LINES >= 200, 'expected >= 200, got ' + lines.TOTAL_LINES);
  assert.equal(lines.getAllLines().length, lines.TOTAL_LINES);
});

test('all 9 scene groups are covered with >= 18 lines each', () => {
  assert.deepEqual(Object.keys(lines.SCENE_GROUPS).sort(), REQUIRED_GROUPS.slice().sort());
  for (const group of REQUIRED_GROUPS) {
    assert.ok(lines.sceneGroupSize(group) >= 18, group + ' has only ' + lines.sceneGroupSize(group));
  }
});

test('every concrete scene pool has >= 18 lines and a valid mood', () => {
  const scenes = lines.listScenes();
  assert.ok(scenes.length >= 9);
  for (const scene of scenes) {
    assert.ok(lines.sceneSize(scene) >= 18, scene + ' has only ' + lines.sceneSize(scene));
    for (const line of lines.getPool(scene)) {
      assert.equal(line.scene, scene);
      assert.match(line.id, new RegExp('^' + scene + '\\.'));
      assert.ok(['idle', 'happy', 'sulky', 'late_night', 'focus'].includes(line.mood), line.id + ' bad mood ' + line.mood);
    }
  }
});

test('sub buckets are complete for time / touch / focus triggers', () => {
  for (const [scene, subs] of Object.entries(REQUIRED_SUBS)) {
    for (const sub of subs) {
      const pool = lines.getPool(scene, sub);
      assert.ok(pool.length >= 3, scene + '.' + sub + ' only has ' + pool.length);
    }
  }
  assert.deepEqual(
    ['morning', 'afternoon', 'evening', 'late_night'].map((sub) => lines.getPool('boot', sub).length),
    [6, 6, 6, 6]
  );
});

test('line ids are unique and every entry has text/mood/scene/sub', () => {
  const seen = new Set();
  for (const line of lines.getAllLines()) {
    assert.ok(line.id && !seen.has(line.id), 'duplicate id ' + line.id);
    seen.add(line.id);
    assert.equal(typeof line.text, 'string');
    assert.ok(line.text.length >= 5, line.id + ' text too short');
    assert.equal(typeof line.scene, 'string');
    assert.equal(typeof line.sub, 'string');
  }
  assert.equal(seen.size, lines.TOTAL_LINES);
});

test('renderLine fills title / artist / displayName for every line', () => {
  const ctx = { displayName: '小灯', title: '晴天', artist: '周杰伦' };
  for (const line of lines.getAllLines()) {
    const text = lines.renderLine(line.text, ctx);
    assertClean(text, line.id);
    assert.doesNotMatch(text, /Lumi/, line.id + ' hard-codes the character name: ' + text);
    if (line.text.includes('{title}')) assert.match(text, /晴天/, line.id + ' did not fill title');
    if (line.text.includes('{artist}')) assert.match(text, /周杰伦/, line.id + ' did not fill artist');
  }
});

test('missing context degrades to graceful fallbacks', () => {
  for (const line of lines.getAllLines()) {
    const text = lines.renderLine(line.text, {});
    assertClean(text, line.id + ' (empty ctx)');
    assertClean(lines.renderLine(line.text, null), line.id + ' (null ctx)');
  }
  assert.equal(lines.renderLine('《{title}》/ {artist}', {}), '《无名曲》/ 未知歌手');
});

test('renderLine supports a custom displayName and never leaks the default', () => {
  for (const line of lines.getAllLines()) {
    const text = lines.renderLine(line.text, { displayName: '阿灯', title: '夜曲', artist: '某乐队' });
    assert.doesNotMatch(text, /Lumi/);
  }
  assert.equal(lines.renderLine('我是{name}。', { displayName: '阿灯' }), '我是阿灯。');
  assert.equal(lines.renderLine('我是{name}。', {}), '我是Lumi。');
});

test('renderLine cleans unknown slots, braces and null-ish values', () => {
  assert.equal(lines.renderLine('{foo}好{', {}), '好');
  assert.equal(lines.renderLine('听{title}吧', { title: null }), '听无名曲吧');
  assert.equal(lines.renderLine('听{unknownSlot}吧', {}), '听吧');
  assert.equal(lines.renderLine('', {}), '');
  assert.equal(lines.renderLine(null, {}), '');
  assert.doesNotMatch(lines.renderLine('{artist}，{title}', { artist: '', title: undefined }), /\{\}|undefined|null/);
});

test('long_listen offers a quick rest action and moods stay whitelisted', () => {
  const withAction = lines.getPool('long_listen').filter((line) => line.action);
  assert.ok(withAction.length >= 6, 'expected several rest_hint actions');
  for (const line of withAction) {
    assert.equal(line.action.id, 'rest_hint');
    assert.ok(line.action.label.includes('歇'));
  }
  assert.ok(lines.getPool('overheat_poke').every((line) => line.mood === 'sulky'));
  assert.ok(lines.getPool('late_night').every((line) => line.mood === 'late_night'));
  assert.ok(lines.getPool('focus').every((line) => line.mood === 'focus'));
});

test('time buckets and sub resolution match the trigger contract', () => {
  assert.equal(lines.bucketForHour(7), 'morning');
  assert.equal(lines.bucketForHour(14), 'afternoon');
  assert.equal(lines.bucketForHour(20), 'evening');
  assert.equal(lines.bucketForHour(23), 'late_night');
  assert.equal(lines.bucketForHour(3), 'late_night');
  assert.equal(lines.resolveSub('boot', {}, 23), 'late_night');
  assert.equal(lines.resolveSub('interact', { sub: 'antenna' }, 12), 'antenna');
  assert.equal(lines.resolveSub('long_listen', { minutes: 120 }, 12), 'hour2');
  assert.equal(lines.resolveSub('long_listen', { minutes: 60 }, 12), 'hour1');
  assert.equal(lines.resolveSub('track_change', { source: 'picked' }, 12), 'picked');
  assert.equal(lines.resolveSub('track_change', {}, 12), 'natural');
});