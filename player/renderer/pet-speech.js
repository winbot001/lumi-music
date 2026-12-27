'use strict';

/* ---------------------------------------------------------------
   Lumi · speech scheduler (Phase 3)

   Two channels:
     proactive  – Lumi starts the conversation. Strictly rate limited
                  (<= 1 / hour, <= 8 / day, doubled night cooldown) and
                  silenced by suppressProactive (focus / DND).
     passive    – replies to the user's own actions. No proactive quota,
                  but a short per-scene debounce so hovers and skips do
                  not strobe text.

   Also owns the 60-minute LRU de-duplication, adjacent-line ban and a
   traceable decision log ("why did it speak / why not").

   Works in Electron (<script>, exposes window.lumiSpeech) and Node
   (module.exports = createSpeechEngine + singleton helpers).
---------------------------------------------------------------- */

(function initPetSpeech(root) {
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  const DEDUPE_WINDOW = HOUR;
  const LOG_LIMIT = 30;
  const DEFAULT_DISPLAY_NAME = 'Lumi';

  const REASONS = Object.freeze({
    OK: 'ok',
    FORCED: 'forced',
    DISABLED: 'disabled',
    SUPPRESSED: 'suppressed_proactive',
    QUOTA_HOUR: 'quota_hour',
    QUOTA_HOUR_NIGHT: 'quota_hour_night',
    QUOTA_DAY: 'quota_day',
    COOLDOWN: 'cooldown',
    UNKNOWN_SCENE: 'unknown_scene',
    EMPTY_POOL: 'empty_pool',
    ADJACENT_REPEAT: 'adjacent_repeat',
    NO_BANK: 'no_line_bank',
  });

  // Passive debounce per scene. interact sits in the required 3.5–6s band;
  // track changes may refresh every 1.5s without feeling laggy.
  const PASSIVE_COOLDOWN = {
    boot: 3000,
    next_day: 3000,
    play_first: 2000,
    track_change: 1500,
    rapid_skip: 2000,
    long_listen: 2000,
    late_night: 3000,
    idle_wake: 5000,
    interact: 4200,
    overheat_poke: 1500,
    focus: 800,
  };
  const DEFAULT_PASSIVE_COOLDOWN = 1500;

  function localDayKey(timeMs) {
    const date = new Date(timeMs);
    return (
      date.getFullYear() +
      '-' +
      String(date.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(date.getDate()).padStart(2, '0')
    );
  }

  function isNightHour(hour) {
    return hour >= 23 || hour < 6;
  }

  function loadDefaultBank() {
    if (root && root.LumiPetLines) return root.LumiPetLines;
    if (typeof require === 'function') {
      try {
        return require('./pet-lines.js');
      } catch {
        return null;
      }
    }
    return null;
  }

  function cloneAction(action) {
    if (!action || typeof action !== 'object') return null;
    const id = action.id === undefined || action.id === null ? '' : String(action.id).trim();
    const label = action.label === undefined || action.label === null ? '' : String(action.label).trim();
    if (!id && !label) return null;
    return { id: id || 'action', label: label || '知道了' };
  }

  /**
   * @param {object} [options]
   * @param {object} [options.bank]     line bank (defaults to window.LumiPetLines)
   * @param {Function} [options.now]    injectable clock, returns epoch ms
   * @param {Function} [options.random] injectable RNG in [0, 1)
   * @param {string} [options.displayName]
   * @param {object} [options.passiveCooldownMs]
   * @param {number} [options.proactiveHourLimit]
   * @param {number} [options.proactiveDayLimit]
   * @param {number} [options.dedupeWindowMs]
   */
  function createSpeechEngine(options) {
    const config = options && typeof options === 'object' ? options : {};
    const bank = config.bank || loadDefaultBank();
    const clock = typeof config.now === 'function' ? config.now : () => Date.now();
    const random = typeof config.random === 'function' ? config.random : Math.random;
    const displayName = config.displayName ? String(config.displayName) : DEFAULT_DISPLAY_NAME;
    const proactiveHourLimit = Number.isFinite(config.proactiveHourLimit)
      ? Math.max(1, Math.floor(config.proactiveHourLimit))
      : 1;
    const proactiveDayLimit = Number.isFinite(config.proactiveDayLimit)
      ? Math.max(1, Math.floor(config.proactiveDayLimit))
      : 8;
    const dedupeWindowMs = Number.isFinite(config.dedupeWindowMs)
      ? Math.max(0, config.dedupeWindowMs)
      : DEDUPE_WINDOW;
    const cooldowns = Object.assign({}, PASSIVE_COOLDOWN, config.passiveCooldownMs || {});
    const initialAffinity = Number.isFinite(config.affinity)
      ? Math.min(100, Math.max(0, Number(config.affinity)))
      : 30;

    function resolveTier(value) {
      if (bank && typeof bank.affinityTier === 'function') return bank.affinityTier(value);
      const number = Number(value);
      const safe = Number.isFinite(number) ? Math.min(100, Math.max(0, number)) : 30;
      if (safe < 35) return 'newcomer';
      if (safe < 70) return 'familiar';
      return 'close';
    }

    const state = {
      enabled: config.enabled === false ? false : true,
      suppressProactive: config.suppressProactive === true,
      suppressReason: config.suppressProactive === true ? String(config.suppressReason || 'manual') : '',
      activeDisplayName: displayName,
      affinity: initialAffinity,
      affinityTier: resolveTier(initialAffinity),
      lastLineId: '',
      usedAtById: new Map(),
      lastSpokenAtByScene: new Map(),
      proactiveTimes: [],
      dayKey: '',
      dayCount: 0,
    };
    const logs = [];

    function now() {
      const value = Number(clock());
      return Number.isFinite(value) ? value : Date.now();
    }

    function hourOf(timeMs) {
      return new Date(timeMs).getHours();
    }

    function prune(timeMs) {
      const day = localDayKey(timeMs);
      if (day !== state.dayKey) {
        state.dayKey = day;
        state.dayCount = 0;
      }
      const keepAfter = timeMs - DAY;
      state.proactiveTimes = state.proactiveTimes.filter((at) => at > keepAfter);
      for (const [id, usedAt] of state.usedAtById) {
        if (timeMs - usedAt >= dedupeWindowMs) state.usedAtById.delete(id);
      }
    }

    function currentWindowMs(timeMs) {
      return isNightHour(hourOf(timeMs)) ? HOUR * 2 : HOUR;
    }

    function hourCount(timeMs) {
      const since = timeMs - currentWindowMs(timeMs);
      return state.proactiveTimes.filter((at) => at > since).length;
    }

    function log(entry) {
      logs.push(entry);
      while (logs.length > LOG_LIMIT) logs.shift();
    }

    function record(timeMs, scene, spoken, id, reason, extra) {
      const entry = {
        at: new Date(timeMs).toISOString(),
        atMs: timeMs,
        scene: String(scene),
        spoken: !!spoken,
        id: id || null,
        reason,
      };
      if (extra) {
        if (extra.sub) entry.sub = extra.sub;
        if (extra.proactive) entry.proactive = true;
      }
      log(entry);
      return entry;
    }

    function makeResult(spoken, scene, line, reason, extra) {
      const ctx = extra && extra.ctx ? extra.ctx : {};
      const text = spoken && line ? renderText(line, ctx) : '';
      return {
        spoken: !!spoken,
        id: spoken && line ? line.id : null,
        scene: String(scene),
        text,
        mood: spoken && line ? line.mood || 'idle' : 'idle',
        action: spoken && line ? cloneAction(line.action) : null,
        reason,
        sub: extra && extra.sub ? extra.sub : '',
        proactive: !!(extra && extra.proactive),
      };
    }

    function renderText(line, ctx) {
      if (!line) return '';
      if (bank && typeof bank.renderLine === 'function') {
        return bank.renderLine(line.text, { ...ctx, displayName: state.activeDisplayName });
      }
      return String(line.text || '')
        .replace(/\{name\}/g, state.activeDisplayName)
        .replace(/\{[a-zA-Z0-9_]+\}/g, '')
        .trim();
    }

    function resolveSub(scene, ctx, timeMs) {
      if (ctx && typeof ctx.sub === 'string' && ctx.sub) return ctx.sub;
      if (bank && typeof bank.resolveSub === 'function') {
        return bank.resolveSub(scene, ctx || {}, hourOf(timeMs));
      }
      return 'default';
    }

    function getPool(scene, sub) {
      if (!bank || typeof bank.getPool !== 'function') return [];
      try {
        return bank.getPool(scene, sub) || [];
      } catch {
        return [];
      }
    }

    function cooldownFor(scene) {
      const value = cooldowns[scene];
      return Number.isFinite(value) ? value : DEFAULT_PASSIVE_COOLDOWN;
    }

    /**
     * Pick a line from the pool.
     * - never a line used in the last 60 minutes when fresh ones remain;
     * - when the pool is exhausted, fall back to the least-recently-used line;
     * - in both cases the previous line cannot be repeated immediately.
     */
    function pickLine(pool, timeMs) {
      const tiered =
        bank && typeof bank.filterPoolForTier === 'function'
          ? bank.filterPoolForTier(pool, state.affinityTier)
          : pool;
      const candidates = Array.isArray(tiered) && tiered.length ? tiered : pool;
      const fresh = [];
      const stale = [];
      for (const line of candidates) {
        const usedAt = state.usedAtById.get(line.id);
        if (usedAt === undefined || timeMs - usedAt >= dedupeWindowMs) fresh.push(line);
        else stale.push({ line, usedAt });
      }

      if (fresh.length) {
        let index = Math.floor(random() * fresh.length);
        if (!Number.isFinite(index) || index < 0) index = 0;
        index %= fresh.length;
        let chosen = fresh[index];
        if (chosen.id === state.lastLineId && fresh.length > 1) {
          chosen = fresh[(index + 1) % fresh.length];
        }
        return { line: chosen, exhausted: false };
      }

      // Everything was said recently: gracefully replay the oldest one.
      stale.sort((a, b) => a.usedAt - b.usedAt);
      for (const entry of stale) {
        if (entry.line.id !== state.lastLineId) return { line: entry.line, exhausted: true };
      }
      return { line: null, exhausted: true };
    }

    function deny(scene, reason, timeMs, extra) {
      record(timeMs, scene, false, null, reason, extra);
      return makeResult(false, scene, null, reason, extra);
    }

    /**
     * @param {string} scene
     * @param {object} [ctx] slots (title/artist/sub/bucket/source/minutes)
     * @param {object} [opts] { proactive?: boolean, force?: boolean }
     */
    function trigger(scene, ctx, opts) {
      const context = ctx && typeof ctx === 'object' ? ctx : {};
      const optionsIn = opts && typeof opts === 'object' ? opts : {};
      const proactive = optionsIn.proactive === true;
      const force = optionsIn.force === true;
      const timeMs = now();
      const sceneName = String(scene || '');
      prune(timeMs);
      const sub = resolveSub(sceneName, context, timeMs);
      const meta = { ctx: context, sub, proactive };

      if (!state.enabled) return deny(sceneName, REASONS.DISABLED, timeMs, meta);

      const pool = getPool(sceneName, sub);
      if (!bank) return deny(sceneName, REASONS.NO_BANK, timeMs, meta);
      if (!pool.length) {
        const reason = bank && bank.SCENE_DEFS && bank.SCENE_DEFS[sceneName]
          ? REASONS.EMPTY_POOL
          : REASONS.UNKNOWN_SCENE;
        return deny(sceneName, reason, timeMs, meta);
      }

      if (proactive && !force) {
        if (state.suppressProactive) return deny(sceneName, REASONS.SUPPRESSED, timeMs, meta);
        if (state.dayCount >= proactiveDayLimit) return deny(sceneName, REASONS.QUOTA_DAY, timeMs, meta);
        if (hourCount(timeMs) >= proactiveHourLimit) {
          const nightReason = isNightHour(hourOf(timeMs)) ? REASONS.QUOTA_HOUR_NIGHT : REASONS.QUOTA_HOUR;
          return deny(sceneName, nightReason, timeMs, meta);
        }
      }

      if (!proactive && !force) {
        const lastAt = state.lastSpokenAtByScene.get(sceneName);
        const cooldown = cooldownFor(sceneName);
        if (Number.isFinite(lastAt) && timeMs - lastAt < cooldown) {
          return deny(sceneName, REASONS.COOLDOWN, timeMs, meta);
        }
      }

      const picked = pickLine(pool, timeMs);
      if (!picked.line) return deny(sceneName, REASONS.ADJACENT_REPEAT, timeMs, meta);

      const line = picked.line;
      state.lastLineId = line.id;
      state.usedAtById.set(line.id, timeMs);
      state.lastSpokenAtByScene.set(sceneName, timeMs);
      if (proactive) {
        state.proactiveTimes.push(timeMs);
        state.dayCount += 1;
      }

      const reason = force ? REASONS.FORCED : REASONS.OK;
      record(timeMs, sceneName, true, line.id, reason, meta);
      return makeResult(true, sceneName, line, reason, meta);
    }

    function setEnabled(value) {
      state.enabled = !!value;
      return state.enabled;
    }

    function getEnabled() {
      return state.enabled;
    }

    function setSuppressProactive(value, reason) {
      state.suppressProactive = !!value;
      state.suppressReason = value ? String(reason || 'manual') : '';
      return state.suppressProactive;
    }

    function setDisplayName(value) {
      const next = value === undefined || value === null ? '' : String(value).trim();
      state.activeDisplayName = next || DEFAULT_DISPLAY_NAME;
      return state.activeDisplayName;
    }

    /**
     * Phase 6: relationship tier gently changes which lines can be picked.
     * Newcomers skip the most intimate lines, close companions skip the
     * distant ones; there is no other penalty.
     */
    function setAffinity(value) {
      const number = Number(value);
      state.affinity = Number.isFinite(number) ? Math.min(100, Math.max(0, number)) : 30;
      state.affinityTier = resolveTier(state.affinity);
      return { affinity: state.affinity, tier: state.affinityTier };
    }

    function getAffinity() {
      return { affinity: state.affinity, tier: state.affinityTier };
    }

    function getState() {
      const timeMs = now();
      prune(timeMs);
      const windowMs = currentWindowMs(timeMs);
      const count = hourCount(timeMs);
      const cooldownsLeft = {};
      for (const scene of Object.keys(cooldowns)) {
        const lastAt = state.lastSpokenAtByScene.get(scene);
        const cooldown = cooldownFor(scene);
        cooldownsLeft[scene] = Number.isFinite(lastAt) ? Math.max(0, cooldown - (timeMs - lastAt)) : 0;
      }
      return {
        enabled: state.enabled,
        suppressProactive: state.suppressProactive,
        suppressReason: state.suppressReason,
        displayName: state.activeDisplayName,
        now: new Date(timeMs).toISOString(),
        hour: hourOf(timeMs),
        night: isNightHour(hourOf(timeMs)),
        proactiveWindowMs: windowMs,
        proactiveHourCount: count,
        proactiveHourLimit,
        proactiveDayCount: state.dayCount,
        proactiveDayLimit,
        remainingHour: Math.max(0, proactiveHourLimit - count),
        remainingDay: Math.max(0, proactiveDayLimit - state.dayCount),
        dedupeWindowMs,
        dedupeTracked: state.usedAtById.size,
        affinity: state.affinity,
        affinityTier: state.affinityTier,
        lastLineId: state.lastLineId,
        cooldowns: cooldownsLeft,
        logCount: logs.length,
      };
    }

    function getRecentLogs(limit) {
      const count = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : LOG_LIMIT;
      return logs.slice(Math.max(0, logs.length - count)).map((entry) => ({ ...entry }));
    }

    return {
      trigger,
      setEnabled,
      getEnabled,
      setSuppressProactive,
      setDisplayName,
      setAffinity,
      getAffinity,
      getState,
      getRecentLogs,
      // exposed for debugging / tests, not part of the public contract
      __config: {
        proactiveHourLimit,
        proactiveDayLimit,
        dedupeWindowMs,
        passiveCooldownMs: { ...cooldowns },
      },
    };
  }

  const api = {
    REASONS,
    PASSIVE_COOLDOWN,
    DEFAULT_PASSIVE_COOLDOWN,
    createSpeechEngine,
    isNightHour,
    localDayKey,
  };

  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.LumiPetSpeech = api;
    if (!root.lumiSpeech) {
      root.lumiSpeech = createSpeechEngine();
    }
  }
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);