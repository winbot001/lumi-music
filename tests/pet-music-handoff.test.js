'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const videos = require('../renderer/pet-video-actions');
const source = fs.readFileSync(path.join(__dirname, '../renderer/pet-motion.js'), 'utf8');

// Load the actual prop controller with an inert DOM and clock. Drive the two
// separate checks in the video player (request and first decoded frame).
function fixture(options = { auto: true }, name = 'wooden_fish') {
  let now = 0;
  const body = { dataset: {}, className: '', classList: { add(){}, remove(){}, toggle(){} } };
  const document = {
    body, hidden: false, documentElement: { style: { setProperty(){} } },
    querySelector: () => null, getElementById: () => null, querySelectorAll: () => [], addEventListener(){},
  };
  const window = {
    LumiMotionLibrary: require('../renderer/pet-motion-library'),
    LumiMotionDirector: require('../renderer/pet-director'),
    __lumiPerformanceV2: true,
    setTimeout: () => 1, setInterval: () => 1, clearTimeout(){}, clearInterval(){},
  };
  vm.runInNewContext(source, { document, window, performance: { now: () => now } });
  const motion = window.lumiMotion;
  motion.setActivity(name, { ...options, force: true });
  // Speech can keep the activity alive when the play event first arrives.
  motion.setSpeaking(true);
  motion.play();
  now += 2400;
  const video = { play(){}, pause(){}, load(){}, removeAttribute(){} };
  const player = videos.createPlayer({
    video, body, clock: () => now, setTimer: () => 1, clearTimer(){},
    canPlay: (manual, kind) => manual || motion.allowsAutomaticVideo(kind),
    onActive: (active, kind) => motion.setVideoPerformanceActive(active, kind),
  });
  return { motion, player, video, start: () => player.trigger({kind:'music-start'}) };
}

test('music can take over a director woodfish only after the video plays', () => {
  const { motion, player, video, start } = fixture();
  assert.equal(motion.getActivity().activity, 'wooden_fish');
  assert.equal(motion.tapWoodenFish({auto: true}).ok, true);
  assert.equal(motion.allowsAutomaticVideo('unknown'), false);
  assert.equal(start(), true);
  assert.equal(motion.getActivity().activity, 'wooden_fish');
  video.onerror();
  assert.equal(motion.getActivity().activity, 'wooden_fish');
  assert.equal(start(), true);
  video.onplaying();
  assert.equal(player.getState().playing, true);
  assert.equal(motion.getActivity().activity, null);
  player.cancelFamily('dance');
  assert.equal(player.getState(), null);
});

test('a user-selected woodfish or drink retains priority over automatic dance', () => {
  for (const name of ['wooden_fish', 'charging_sip']) {
    const {motion, start} = fixture({}, name);
    assert.equal(start(), false);
    assert.equal(motion.getActivity().activity, name);
  }
  assert.equal(fixture({lockStance: false}, 'wooden_fish').start(), false);
  assert.equal(fixture({lockStance: false}, 'charging_sip').start(), true);
});

test('focus and confirmed plan celebrations can replace only an unclaimed idle woodfish', () => {
  for (const event of [{kind:'focus-complete'}, {kind:'plan-complete',steps:2}, {kind:'plan-complete',steps:3}]) {
    const { motion, player, video } = fixture();
    assert.equal(player.trigger(event), true);
    video.onplaying();
    assert.equal(motion.getActivity().activity, null);
    assert.equal(player.getState().manual, false);
    assert.equal(fixture({}).player.trigger(event), false);
    const tapped = fixture();
    tapped.motion.tapWoodenFish();
    assert.equal(tapped.player.trigger(event), false);
  }
});

test('a manual tap takes over an automatic woodfish even while the video is loading', () => {
  const { motion, player, video, start } = fixture();
  assert.equal(start(), true);
  const until = motion.getActivity().until;
  assert.equal(motion.tapWoodenFish().ok, true);
  video.onplaying();
  assert.equal(player.getState(), null);
  assert.equal(motion.getActivity().activity, 'wooden_fish');
  assert.equal(motion.getActivity().until, until);
  motion.setSpeaking(false);
  motion.play();
  assert.equal(motion.getActivity().activity, 'wooden_fish');
  assert.equal(start(), false);
  motion.stopActivity();
  assert.equal(start(), true);
});
