'use strict';

/* ---------------------------------------------------------------
   Lumi · anti-repeat director

   纯逻辑、无 DOM，浏览器全局 window.LumiMotionDirector 与 Node
   module.exports 双通道，供 pet-motion.js 和单元测试共用。

   规则：
   - 同一动作/小剧场 60~120 秒 LRU 冷却，冷却期内不重播；
   - 主标签（nod/tilt/wave/...）禁止相邻；
   - 每次执行注入 { mirror, speed, intensity } 参数微变；
   - 30% 概率返回静谧呼吸空档，避免每 3 秒机械抽搐；
   - 按 Stance.dwell 与 next 状态转移图推进宏观姿态。
---------------------------------------------------------------*/

(function (root, factory) {
  const dependency =
    root && root.LumiMotionLibrary
      ? root.LumiMotionLibrary
      : typeof require === 'function'
        ? require('./pet-motion-library')
        : null;
  const api = factory(dependency);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LumiMotionDirector = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (library) {
  if (!library) throw new Error('LumiMotionDirector requires LumiMotionLibrary');

  const DIRECTOR_LIMITS = {
    cooldown: [60000, 120000],
    restChance: 0.3,
    restMs: [1800, 3600],
    sequenceChance: 0.14,
    transitionChance: 0.45,
    historyLimit: 24,
    historyView: 5,
    // Pack A：待机/休息期低频率进入生活化活动姿态（敲木鱼 / 打字 / 扫地 / 捧杯）。
    // 低频 + 独立 LRU 冷却，避免每 10 秒就"摆道具"。
    activity: {
      chance: 0.18,
      cooldown: [150000, 300000],
    },
  };

  function createDirector(options = {}) {
    const lib = options.library || library;
    const rng = typeof options.rng === 'function' ? options.rng : Math.random;
    const clock = typeof options.now === 'function' ? options.now : () => Date.now();
    const limits = {
      ...DIRECTOR_LIMITS,
      ...(options.limits || {}),
      cooldown: (options.limits && options.limits.cooldown) || DIRECTOR_LIMITS.cooldown,
    };

    const state = {
      stance: options.stance || 'calm_float',
      stanceDwellUntil: 0,
      cooldowns: new Map(),
      history: [],
      lastLabel: null,
      lastId: null,
      auto: options.auto !== false,
    };

    function sessionNow(ctx) {
      return ctx && Number.isFinite(ctx.now) ? ctx.now : clock();
    }

    function randRange(range) {
      return range[0] + rng() * (range[1] - range[0]);
    }

    function round(value, digits = 3) {
      const factor = Math.pow(10, digits);
      return Math.round(value * factor) / factor;
    }

    function resolveStance(id) {
      return lib.STANCES[id] ? id : 'calm_float';
    }

    function stanceDwell(stanceId) {
      const stance = lib.STANCES[stanceId] || lib.STANCES.calm_float;
      return randRange(stance.dwell || [9000, 16000]);
    }

    function syncStance(ctx) {
      const requested = ctx && ctx.stance ? resolveStance(ctx.stance) : null;
      if (requested && requested !== state.stance) {
        state.stance = requested;
        state.stanceDwellUntil = sessionNow(ctx) + stanceDwell(requested);
      }
    }

    function pickNextStance(stanceId) {
      const stance = lib.STANCES[stanceId] || lib.STANCES.calm_float;
      const next = Array.isArray(stance.next) ? stance.next.filter((id) => lib.STANCES[id]) : [];
      if (!next.length) return stanceId;
      // 权重按数组顺序递减，但不排除当前姿态（允许原地停留）。
      const weights = next.map((_, idx) => next.length - idx);
      const total = weights.reduce((sum, w) => sum + w, 0);
      let roll = rng() * total;
      for (let i = 0; i < next.length; i += 1) {
        roll -= weights[i];
        if (roll <= 0) return next[i];
      }
      return next[next.length - 1];
    }

    function maybeAdvanceStance(ctx) {
      const now = sessionNow(ctx);
      if (!state.stanceDwellUntil) {
        state.stanceDwellUntil = now + stanceDwell(state.stance);
        return null;
      }
      if (now < state.stanceDwellUntil) return null;
      const previous = state.stance;
      let next = previous;
      if (rng() < limits.transitionChance) {
        next = pickNextStance(previous);
      }
      state.stance = next;
      state.stanceDwellUntil = now + stanceDwell(next);
      return next !== previous ? next : null;
    }

    // ---------------------------------------------------------- Pack A · activities
    //
    // 生活化活动只在调用方显式允许（allowActivity）时出现：待机、休息、hover
    // 这些"没事干"的阶段。听歌 / 专注 / 睡眠仍然走原来的动作池。
    function activityPool() {
      const ids = Array.isArray(lib.ACTIVITY_STANCES) ? lib.ACTIVITY_STANCES : [];
      return ids.filter((id) => !!lib.STANCES[id]);
    }

    function maybeActivity(ctx) {
      if (!ctx || ctx.allowActivity !== true) return null;
      const pool = activityPool();
      if (!pool.length) return null;
      const now = sessionNow(ctx);
      const chance = ctx.activityChance == null ? limits.activity.chance : Number(ctx.activityChance);
      if (!(rng() < chance)) return null;
      const eligible = pool.filter((id) => !isCooling('activity:' + id, now) && id !== state.stance);
      if (!eligible.length) return null;
      const id = eligible[Math.floor(rng() * eligible.length)];
      const cooldownUntil = now + randRange(limits.activity.cooldown);
      state.cooldowns.set('activity:' + id, cooldownUntil);
      const dwell = lib.STANCES[id].dwell || [14000, 26000];
      const dwellMs = randRange(dwell);
      state.stance = id;
      state.stanceDwellUntil = now + dwellMs;
      const entry = {
        kind: 'activity',
        id: null,
        label: 'activity',
        stance: id,
        at: now,
        dwellMs,
        cooldownUntil,
        params: null,
      };
      record(entry);
      return entry;
    }

    function record(entry) {
      state.history.push(entry);
      if (state.history.length > limits.historyLimit) state.history.shift();
      if (entry.kind === 'atom' || entry.kind === 'sequence') {
        state.lastId = entry.id;
        state.lastLabel = entry.label;
      }
    }

    function cooldownFor(now) {
      return now + randRange(limits.cooldown);
    }

    function atomPool(stanceId) {
      const stance = lib.STANCES[stanceId] || lib.STANCES.calm_float;
      const tags = new Set(stance.tags || []);
      const allowed = lib.ATOM_IDS.map((id) => lib.ATOMS[id]).filter((atom) => {
        if (tags.has(atom.label)) return true;
        return (atom.tags || []).some((tag) => tags.has(tag));
      });
      return allowed.length ? allowed : lib.ATOM_IDS.map((id) => lib.ATOMS[id]);
    }

    function sequencePool(stanceId) {
      const stance = lib.STANCES[stanceId] || lib.STANCES.calm_float;
      const tags = new Set(stance.tags || []);
      const allowed = lib.SEQUENCE_IDS.map((id) => lib.SEQUENCES[id]).filter((seq) =>
        (seq.tags || []).some((tag) => tags.has(tag))
      );
      return allowed.length ? allowed : lib.SEQUENCE_IDS.map((id) => lib.SEQUENCES[id]);
    }

    function isCooling(id, now) {
      const readyAt = state.cooldowns.get(id);
      return Number.isFinite(readyAt) && readyAt > now;
    }

    function isAdjacent(candidate) {
      if (candidate.id === state.lastId) return true;
      if (state.lastLabel && candidate.label === state.lastLabel) return true;
      return false;
    }

    function makeParams() {
      return {
        mirror: rng() < 0.5 ? -1 : 1,
        speed: round(randRange(lib.ARM_LIMITS.speed)),
        intensity: round(randRange(lib.ARM_LIMITS.intensity)),
      };
    }

    function chooseAction(ctx = {}) {
      const now = sessionNow(ctx);
      syncStance(ctx);
      const stanceChanged = maybeAdvanceStance(ctx);
      const stanceId = state.stance;

      const wantSequence =
        ctx.allowSequences !== false && rng() < (ctx.sequenceChance == null ? limits.sequenceChance : ctx.sequenceChance);
      const primary = wantSequence ? sequencePool(stanceId) : atomPool(stanceId);
      const fallback = wantSequence ? atomPool(stanceId) : sequencePool(stanceId);

      const filter = (pool) =>
        pool.filter((candidate) => !isCooling(candidate.id, now) && !isAdjacent(candidate));

      let eligible = filter(primary);
      let kind = wantSequence ? 'sequence' : 'atom';
      if (!eligible.length) {
        eligible = filter(fallback);
        kind = wantSequence ? 'atom' : 'sequence';
      }
      // 姿态标签太窄时放宽标签限制，但冷却与相邻规则仍然生效。
      if (!eligible.length) {
        eligible = lib.ATOM_IDS.map((id) => lib.ATOMS[id]).filter(
          (candidate) => !isCooling(candidate.id, now) && !isAdjacent(candidate)
        );
        kind = 'atom';
      }
      if (!eligible.length) {
        // 池子被冷却耗尽：返回呼吸空档，让 runtime 稍后再试，而不是硬打破冷却。
        const restMs = randRange(limits.restMs);
        const entry = {
          kind: 'breath',
          id: null,
          label: null,
          params: null,
          at: now,
          stance: stanceChanged,
          restMs,
          cooldownUntil: 0,
        };
        record(entry);
        return entry;
      }

      const candidate = eligible[Math.floor(rng() * eligible.length)];
      const params = makeParams();
      const cooldownUntil = cooldownFor(now);
      state.cooldowns.set(candidate.id, cooldownUntil);
      const entry = {
        kind,
        id: candidate.id,
        label: candidate.label,
        params,
        at: now,
        stance: stanceChanged,
        cooldownUntil,
        duration: candidate.duration,
      };
      record(entry);
      return entry;
    }

    function choose(ctx = {}) {
      const now = sessionNow(ctx);
      syncStance(ctx);
      // 活动姿态优先于普通原子动作：一旦决定"过日子"，就让这段时间安静地过完。
      const activity = maybeActivity(ctx);
      if (activity) return activity;
      const restChance = ctx.restChance == null ? limits.restChance : ctx.restChance;
      if (restChance > 0 && rng() < restChance) {
        const stanceChanged = maybeAdvanceStance(ctx);
        const restMs = randRange(limits.restMs);
        const entry = {
          kind: 'breath',
          id: null,
          label: null,
          params: null,
          at: now,
          stance: stanceChanged,
          restMs,
          cooldownUntil: 0,
        };
        record(entry);
        return entry;
      }
      return chooseAction({ ...ctx, restChance: 0 });
    }

    function pickAction(ctx = {}) {
      return chooseAction({ ...ctx, allowSequences: false });
    }

    function pickSequence(ctx = {}) {
      return chooseAction({ ...ctx, allowSequences: true, sequenceChance: 1 });
    }

    function getHistory(count = limits.historyView) {
      return state.history.slice(-count).map((entry) => ({ ...entry }));
    }

    function getState() {
      return {
        stance: state.stance,
        stanceDwellUntil: state.stanceDwellUntil,
        lastLabel: state.lastLabel,
        lastId: state.lastId,
        auto: state.auto,
        cooldowns: Object.fromEntries(state.cooldowns),
        history: getHistory(limits.historyLimit),
      };
    }

    function getCooldown(id) {
      return state.cooldowns.get(id) || 0;
    }

    function setAuto(value) {
      state.auto = !!value;
      return state.auto;
    }

    function reset() {
      state.stance = 'calm_float';
      state.stanceDwellUntil = 0;
      state.cooldowns.clear();
      state.history.length = 0;
      state.lastLabel = null;
      state.lastId = null;
    }

    return {
      limits,
      state,
      choose,
      chooseAction,
      pickAction,
      pickSequence,
      getHistory,
      getState,
      getCooldown,
      setAuto,
      reset,
    };
  }

  return { DIRECTOR_LIMITS, createDirector };
});