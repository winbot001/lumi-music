'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const energy = require('../renderer/beat-energy');

test('8 拍滑动窗口输出平滑能量均值与高能持续拍数', () => {
  assert.equal(energy.WINDOW_BEATS, 8);
  const tracker = energy.createEnergyTracker();

  let snap = null;
  for (let i = 0; i < 8; i += 1) snap = tracker.push(0.2);
  assert.equal(snap.windowSize, 8);
  assert.equal(tracker.snapshot().window.length, 8);
  assert.ok(Math.abs(snap.energyAvg - 0.2) < 1e-9);
  assert.equal(snap.highStreak, 0);
  assert.equal(snap.tier, 'chill');

  // 强度输入被钳到 0..1，低能拍会打断高能连续计数
  snap = tracker.push(5);
  assert.equal(snap.strength, 1);
  assert.equal(snap.highStreak, 1);
  snap = tracker.push(-3);
  assert.equal(snap.strength, 0);
  assert.equal(snap.highStreak, 0);

  // 窗口只保留最近 8 拍：连续 8 拍高能后均值回到单拍强度
  for (let i = 0; i < 8; i += 1) snap = tracker.push(0.9);
  assert.ok(Math.abs(snap.energyAvg - 0.9) < 1e-9);
  assert.equal(snap.highStreak, 8);
  assert.equal(snap.tier, 'hype');
  assert.equal(tracker.snapshot().window.length, 8);

  const reset = tracker.reset();
  assert.equal(reset.beats, 0);
  assert.equal(reset.energyAvg, 0);
  assert.equal(reset.tier, 'chill');
});

test('chill / groove / hype 分档带迟滞，边界不来回跳档', () => {
  const tracker = energy.createEnergyTracker();
  const feed = (value, count = 8) => {
    let snap = null;
    for (let i = 0; i < count; i += 1) snap = tracker.push(value);
    return snap;
  };

  assert.equal(feed(0.45).tier, 'groove');
  assert.equal(feed(0.8).tier, 'hype');
  assert.equal(feed(0.58).tier, 'hype'); // 仍在 hype 关闭阈值（0.56）之上
  assert.equal(feed(0.4).tier, 'groove');
  assert.equal(feed(0.34).tier, 'groove'); // 仍在 groove 关闭阈值（0.32）之上
  assert.equal(feed(0.2).tier, 'chill');

  // 连续高能拍数可以在均值不足以升到 hype_on 时提前进入 hype
  const streaky = energy.createEnergyTracker();
  let snap = null;
  for (let i = 0; i < 5; i += 1) snap = streaky.push(0.65);
  assert.equal(snap.highStreak, 5);
  assert.equal(snap.tier, 'hype');
  assert.equal(streaky.push(0.4).highStreak, 0);

  assert.equal(energy.classifyTier(0.7), 'hype');
  assert.equal(energy.classifyTier(0.5), 'groove');
  assert.equal(energy.classifyTier(0.1), 'chill');
  assert.equal(energy.classifyTier(2), 'hype');
});

test('切档防抖 4s：冷却内不切档，冷却结束才允许一次切换', () => {
  assert.equal(energy.TIER_COOLDOWN_MS, 4000);
  const debouncer = energy.createTierDebouncer();
  assert.equal(debouncer.request('chill', 0), 'chill');
  assert.equal(debouncer.request('chill', 900), null);
  assert.equal(debouncer.request('groove', 3999), null);
  assert.equal(debouncer.request('groove', 4000), 'groove');
  assert.equal(debouncer.request('hype', 7999), null);
  assert.equal(debouncer.request('hype', 8000), 'hype');
  assert.equal(debouncer.request('hype', 9000), null);
  assert.equal(debouncer.appliedTier, 'hype');
  assert.equal(debouncer.request('nonsense', 20000), null);

  debouncer.reset('chill', 10000);
  assert.equal(debouncer.appliedTier, 'chill');
  assert.equal(debouncer.request('hype', 10001), null);
  assert.equal(debouncer.request('hype', 14000), 'hype');

  // 自定义冷却可用于更苛刻的验收
  const strict = energy.createTierDebouncer({ cooldownMs: 9000 });
  assert.equal(strict.request('groove', 0), 'groove');
  assert.equal(strict.request('hype', 8000), null);
  assert.equal(strict.request('hype', 9000), 'hype');
});

test('分档到听歌姿态的映射稳定', () => {
  assert.deepEqual(energy.TIER_TO_STANCE, {
    chill: 'vibe_chill',
    groove: 'vibe_groove',
    hype: 'vibe_hype',
  });
  assert.deepEqual(energy.TIERS, ['chill', 'groove', 'hype']);
  assert.ok(energy.THRESHOLDS.hypeOn > energy.THRESHOLDS.grooveOn);
  assert.ok(energy.THRESHOLDS.hypeOff < energy.THRESHOLDS.hypeOn);
  assert.ok(energy.THRESHOLDS.grooveOff < energy.THRESHOLDS.grooveOn);
});