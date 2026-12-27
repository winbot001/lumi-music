'use strict';

/* ---------------------------------------------------------------
   Lumi · beat energy window (Phase 2)

   把原始节拍强度沉淀成"这首曲子现在有多炸"的稳定信号：
   - 近 WINDOW_BEATS（默认 8）拍的滑动窗口能量均值 energyAvg（0..1）
   - 连续高能拍数 highStreak
   - 带迟滞的 chill / groove / hype 分档
   - 4s 切档防抖器，避免一首歌里每拍来回跳档

   纯逻辑、无 DOM，浏览器全局 LumiBeatEnergy 与 Node module.exports 共用。
---------------------------------------------------------------*/

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LumiBeatEnergy = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const WINDOW_BEATS = 8;
  const TIER_COOLDOWN_MS = 4000;
  const HIGH_ENERGY_STRENGTH = 0.62;
  const TIERS = ['chill', 'groove', 'hype'];

  // 迟滞阈值：升档比降档难一点，配合 4s 冷却彻底压掉边界的来回鬼畜。
  const THRESHOLDS = {
    grooveOn: 0.4,
    grooveOff: 0.32,
    hypeOn: 0.66,
    hypeOff: 0.56,
    streakHype: 5,
    streakHypeEnergy: 0.45,
  };

  const TIER_TO_STANCE = {
    chill: 'vibe_chill',
    groove: 'vibe_groove',
    hype: 'vibe_hype',
  };

  function clamp01(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.min(1, Math.max(0, n));
  }

  function average(list) {
    if (!list.length) return 0;
    let sum = 0;
    for (const value of list) sum += value;
    return sum / list.length;
  }

  function classifyTier(energyAvg, currentTier = 'chill', highStreak = 0) {
    const energy = clamp01(energyAvg);
    if (energy >= THRESHOLDS.hypeOn) return 'hype';
    if (currentTier === 'hype' && energy >= THRESHOLDS.hypeOff) return 'hype';
    if (highStreak >= THRESHOLDS.streakHype && energy >= THRESHOLDS.streakHypeEnergy) return 'hype';
    if (energy >= THRESHOLDS.grooveOn) return 'groove';
    if (currentTier === 'groove' && energy >= THRESHOLDS.grooveOff) return 'groove';
    return 'chill';
  }

  function createEnergyTracker(options = {}) {
    const windowSize = Number.isFinite(options.windowSize)
      ? Math.max(2, Math.round(options.windowSize))
      : WINDOW_BEATS;
    const highStrength = Number.isFinite(options.highStrength)
      ? clamp01(options.highStrength)
      : HIGH_ENERGY_STRENGTH;
    const samples = [];
    let highStreak = 0;
    let beats = 0;
    let tier = TIERS.includes(options.tier) ? options.tier : 'chill';

    function snapshot() {
      return {
        beats,
        windowSize,
        energyAvg: average(samples),
        highStreak,
        tier,
        window: samples.slice(),
      };
    }

    // 每检测到一拍调用一次；返回值可直接塞进 player:beat 负载。
    function push(strength) {
      const value = clamp01(strength);
      samples.push(value);
      while (samples.length > windowSize) samples.shift();
      highStreak = value >= highStrength ? highStreak + 1 : 0;
      beats += 1;
      const energyAvg = average(samples);
      tier = classifyTier(energyAvg, tier, highStreak);
      return { beats, strength: value, energyAvg, highStreak, tier, windowSize };
    }

    function reset(nextTier = 'chill') {
      samples.length = 0;
      highStreak = 0;
      beats = 0;
      tier = TIERS.includes(nextTier) ? nextTier : 'chill';
      return snapshot();
    }

    return { push, snapshot, reset };
  }

  // 稳定分档 → 实际应用：同一档内直接返回 null，冷却窗口内也返回 null。
  function createTierDebouncer(options = {}) {
    const cooldownMs = Number.isFinite(options.cooldownMs)
      ? Math.max(0, options.cooldownMs)
      : TIER_COOLDOWN_MS;
    let appliedTier = TIERS.includes(options.initialTier) ? options.initialTier : null;
    let appliedAt = Number.isFinite(options.initialAt) ? options.initialAt : -Infinity;

    function request(tier, now) {
      if (!TIERS.includes(tier)) return null;
      if (appliedTier == null) {
        appliedTier = tier;
        appliedAt = Number.isFinite(now) ? now : 0;
        return tier;
      }
      if (tier === appliedTier) return null;
      const at = Number.isFinite(now) ? now : appliedAt + cooldownMs;
      if (at - appliedAt < cooldownMs) return null;
      appliedTier = tier;
      appliedAt = at;
      return tier;
    }

    function reset(tier = null, now = 0) {
      appliedTier = TIERS.includes(tier) ? tier : null;
      appliedAt = Number.isFinite(now) ? now : 0;
    }

    return {
      request,
      reset,
      get appliedTier() {
        return appliedTier;
      },
      get appliedAt() {
        return appliedAt;
      },
    };
  }

  return {
    WINDOW_BEATS,
    TIER_COOLDOWN_MS,
    HIGH_ENERGY_STRENGTH,
    THRESHOLDS,
    TIERS,
    TIER_TO_STANCE,
    clamp01,
    classifyTier,
    createEnergyTracker,
    createTierDebouncer,
  };
});