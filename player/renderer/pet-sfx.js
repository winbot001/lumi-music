'use strict';

/* ---------------------------------------------------------------
   Lumi · ultra-light robot foley (Pack A · A2)

   零外部音频资源：全部用原生 WebAudio 振荡器现合成 6 种 35~90ms 的
   极轻机器人拟声。任何一台机器上都不需要额外素材，也不会触发网络请求。

   统一门控（任一命中就静默降级，绝不抛错）：
     - enabled=false（由 pet:settings.sfxEnabled 控制，默认 true）
     - dnd=true（免打扰）
     - 深夜 23:00~05:59
     - document.hidden（桌宠被隐藏 / 窗口不可见）
     - reduced-motion（系统要求减少动效时连声音一起收掉）
     - AudioContext 不可用 / 尚未被用户手势解锁

   Node 单测：本文件不依赖 DOM，`createSfx()` 在无 AudioContext 的环境里
   只返回 { played:false, reason:'unavailable' }，因此可以直接 node --test。
--------------------------------------------------------------- */

(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && typeof root === 'object') root.LumiPetSfx = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  const VERSION = '1.0.0';

  // 深夜静音窗口：23:00 起，到 05:59 结束。
  const QUIET_HOURS = Object.freeze({ start: 23, end: 6 });

  const DEFAULTS = Object.freeze({
    enabled: true,
    dnd: false,
    reducedMotion: false,
    hidden: false,
    volume: 0.9,
    minGapMs: 40,
  });

  // 每种音效都是声明式合成配方：duration/gain 全部落在 35~90ms、音量极低。
  const SOUNDS = Object.freeze({
    wooden_fish: Object.freeze({
      id: 'wooden_fish',
      label: '木鱼闷响',
      duration: 72,
      gain: 0.075,
      minGapMs: 120,
      layers: [
        // 低频衰减正弦 = 空腔闷响；三角波泛音 = 木头被敲到的那一下。
        { type: 'sine', freq: 208, endFreq: 146, gain: 1, attack: 0.004, release: 0.94 },
        { type: 'triangle', freq: 624, endFreq: 520, gain: 0.34, attack: 0.002, release: 0.55 },
      ],
    }),
    pet_head: Object.freeze({
      id: 'pet_head',
      label: '摸头双音上扬',
      duration: 86,
      gain: 0.05,
      minGapMs: 260,
      layers: [
        { type: 'sine', freq: 528, endFreq: 668, gain: 1, attack: 0.006, release: 0.9 },
        { type: 'sine', freq: 792, endFreq: 990, gain: 0.42, attack: 0.01, release: 0.8 },
      ],
    }),
    poke_antenna: Object.freeze({
      id: 'poke_antenna',
      label: '戳天线 blip',
      duration: 46,
      gain: 0.045,
      minGapMs: 120,
      layers: [
        { type: 'square', freq: 1160, endFreq: 1520, gain: 0.4, attack: 0.002, release: 0.85 },
        { type: 'sine', freq: 2320, endFreq: 2760, gain: 0.18, attack: 0.002, release: 0.7 },
      ],
    }),
    // 键盘轻嗒限频到 110ms，快速打字也不会变成噪音墙。
    type_tap: Object.freeze({
      id: 'type_tap',
      label: '键盘轻嗒',
      duration: 36,
      gain: 0.028,
      minGapMs: 110,
      layers: [
        { type: 'triangle', freq: 940, endFreq: 600, gain: 1, attack: 0.002, release: 0.55 },
        { type: 'sine', freq: 1880, endFreq: 1180, gain: 0.22, attack: 0.001, release: 0.4 },
      ],
    }),
    sweep_whoosh: Object.freeze({
      id: 'sweep_whoosh',
      label: '轻扫沙沙',
      duration: 88,
      gain: 0.032,
      minGapMs: 420,
      noise: Object.freeze({ gain: 0.55, attack: 0.012, release: 0.9 }),
      layers: [{ type: 'sine', freq: 330, endFreq: 178, gain: 0.28, attack: 0.01, release: 0.85 }],
    }),
    chime: Object.freeze({
      id: 'chime',
      label: '充能暖和弦',
      duration: 90,
      gain: 0.05,
      minGapMs: 500,
      layers: [
        { type: 'sine', freq: 523.25, endFreq: 523.25, gain: 1, attack: 0.008, release: 0.9 },
        { type: 'sine', freq: 659.25, endFreq: 659.25, gain: 0.7, attack: 0.012, release: 0.85 },
        { type: 'sine', freq: 783.99, endFreq: 783.99, gain: 0.5, attack: 0.016, release: 0.8 },
      ],
    }),
  });

  const SOUND_NAMES = Object.freeze(Object.keys(SOUNDS));

  function clamp(value, min, max) {
    const number = Number(value);
    if (!Number.isFinite(number)) return min;
    return Math.min(max, Math.max(min, number));
  }

  function isQuietHour(hour) {
    const value = Number(hour);
    if (!Number.isFinite(value)) return false;
    const h = Math.floor(((value % 24) + 24) % 24);
    return h >= QUIET_HOURS.start || h < QUIET_HOURS.end;
  }

  function describeSounds() {
    return SOUND_NAMES.map((name) => {
      const sound = SOUNDS[name];
      return {
        id: name,
        label: sound.label,
        duration: sound.duration,
        gain: sound.gain,
        minGapMs: sound.minGapMs || DEFAULTS.minGapMs,
        layers: sound.layers.length + (sound.noise ? 1 : 0),
      };
    });
  }

  /**
   * 门控判定：纯函数，任何输入都不会抛错。
   * @param {object} [input] { enabled, dnd, hidden, reducedMotion, hour, available, locked }
   * @returns {{ allowed: boolean, reason: string }}
   */
  function resolveGate(input) {
    const state = input && typeof input === 'object' ? input : {};
    if (state.enabled === false) return { allowed: false, reason: 'disabled' };
    if (state.hidden) return { allowed: false, reason: 'hidden' };
    if (state.dnd) return { allowed: false, reason: 'dnd' };
    if (state.reducedMotion) return { allowed: false, reason: 'reduced-motion' };
    if (isQuietHour(state.hour)) return { allowed: false, reason: 'quiet-hours' };
    if (state.available === false) return { allowed: false, reason: 'unavailable' };
    if (state.locked) return { allowed: false, reason: 'locked' };
    return { allowed: true, reason: 'ok' };
  }

  /**
   * 创建一套可注入的拟声器。
   * @param {object} [options]
   * @param {Function} [options.AudioContext] 构造函数（浏览器里传 window.AudioContext）
   * @param {number}   [options.sampleRate]
   * @param {Function} [options.now]
   * @param {Function} [options.random]
   * @param {Function} [options.hour] 返回 0-23；缺省用 new Date().getHours()
   * @param {Function} [options.hidden] 返回是否隐藏
   * @param {boolean}  [options.reducedMotion]
   */
  function createSfx(options) {
    const config = options && typeof options === 'object' ? options : {};
    const now = typeof config.now === 'function' ? config.now : () => Date.now();
    const random = typeof config.random === 'function' ? config.random : Math.random;
    const hourOf = typeof config.hour === 'function' ? config.hour : () => new Date().getHours();
    const hiddenOf = typeof config.hidden === 'function' ? config.hidden : () => false;

    const state = {
      enabled: config.enabled === undefined ? DEFAULTS.enabled : !!config.enabled,
      dnd: !!config.dnd,
      reducedMotion: !!config.reducedMotion,
      volume: config.volume === undefined ? DEFAULTS.volume : clamp(config.volume, 0, 1),
      available: true,
      unlocked: false,
      playing: false,
      plays: 0,
      lastReason: 'idle',
      lastPlayedAt: 0,
      lastSound: '',
      errors: 0,
    };

    const lastAt = new Map();
    let ctx = null;
    let ctor = typeof config.AudioContext === 'function' ? config.AudioContext : null;

    // 允许直接注入一个 AudioContext 实例（单测/调试最省事）。
    if (config.audioContext && typeof config.audioContext === 'object') {
      ctx = config.audioContext;
      state.unlocked = ctx.state === 'running' || ctx.state === undefined;
    }
    if (!ctor) {
      const scope = root && typeof root === 'object' ? root : {};
      ctor = scope.AudioContext || scope.webkitAudioContext || null;
    }

    function ensureContext() {
      if (ctx) return ctx;
      if (typeof ctor !== 'function') {
        state.available = false;
        return null;
      }
      try {
        ctx = new ctor();
        state.available = true;
      } catch {
        state.available = false;
        ctx = null;
        return null;
      }
      if (ctx && typeof ctx.state === 'string') {
        state.unlocked = ctx.state === 'running';
        if (!state.unlocked && typeof ctx.resume === 'function') {
          // resume() 可能返回 Promise：异步恢复，失败了也只是安静地不响。
          try {
            const pending = ctx.resume();
            if (pending && typeof pending.then === 'function') {
              pending
                .then(() => {
                  state.unlocked = !!ctx && ctx.state === 'running';
                })
                .catch(() => {});
            }
          } catch {
            /* 保持未解锁 */
          }
        }
      } else {
        state.unlocked = true;
      }
      return ctx;
    }

    function gainValue(sound) {
      return clamp(sound.gain * state.volume, 0, 1);
    }

    function scheduleLayer(target, sound, layer, startAt) {
      const osc = target.createOscillator();
      const amp = target.createGain();
      const durationSec = sound.duration / 1000;
      const attack = Math.max(0.001, Math.min(durationSec * 0.4, layer.attack || 0.004));
      const peak = gainValue(sound) * clamp(layer.gain == null ? 1 : layer.gain, 0, 1);
      osc.type = layer.type || 'sine';
      if (typeof osc.frequency.setValueAtTime === 'function') {
        osc.frequency.setValueAtTime(Math.max(20, layer.freq || 440), startAt);
      }
      if (layer.endFreq && typeof osc.frequency.exponentialRampToValueAtTime === 'function') {
        osc.frequency.exponentialRampToValueAtTime(
          Math.max(20, layer.endFreq),
          startAt + durationSec * clamp(layer.release == null ? 0.9 : layer.release, 0.1, 1)
        );
      }
      if (typeof amp.gain.setValueAtTime === 'function') {
        amp.gain.setValueAtTime(0.0001, startAt);
        amp.gain.linearRampToValueAtTime(peak, startAt + attack);
        amp.gain.exponentialRampToValueAtTime(0.0001, startAt + durationSec);
      }
      osc.connect(amp);
      amp.connect(target.destination);
      osc.start(startAt);
      osc.stop(startAt + durationSec + 0.01);
    }

    function scheduleNoise(target, sound, startAt) {
      if (typeof target.createBuffer !== 'function' || typeof target.createBufferSource !== 'function') return;
      const sampleRate = Number(target.sampleRate) || 44100;
      const length = Math.max(1, Math.floor((sampleRate * sound.duration) / 1000));
      const buffer = target.createBuffer(1, length, sampleRate);
      const data = typeof buffer.getChannelData === 'function' ? buffer.getChannelData(0) : null;
      if (data) {
        for (let i = 0; i < data.length; i += 1) {
          // 轻扫不是白噪音墙：越到后段越弱，整体再压低。
          const decay = 1 - i / data.length;
          data[i] = (random() * 2 - 1) * decay * decay;
        }
      }
      const source = target.createBufferSource();
      const amp = target.createGain();
      source.buffer = buffer;
      const noise = sound.noise || { gain: 0.5, attack: 0.01, release: 0.9 };
      const peak = gainValue(sound) * clamp(noise.gain, 0, 1);
      const durationSec = sound.duration / 1000;
      if (amp.gain && typeof amp.gain.setValueAtTime === 'function') {
        amp.gain.setValueAtTime(0.0001, startAt);
        amp.gain.linearRampToValueAtTime(peak, startAt + Math.max(0.001, noise.attack || 0.01));
        amp.gain.exponentialRampToValueAtTime(0.0001, startAt + durationSec);
      }
      source.connect(amp);
      amp.connect(target.destination);
      source.start(startAt);
      if (typeof source.stop === 'function') source.stop(startAt + durationSec + 0.01);
    }

    function synth(name, sound) {
      const target = ensureContext();
      if (!target || state.available === false) return { played: false, reason: 'unavailable' };
      if (typeof target.state === 'string' && target.state !== 'running') {
        return { played: false, reason: state.unlocked ? 'unavailable' : 'locked' };
      }
      const startAt = (Number(target.currentTime) || 0) + 0.008;
      for (const layer of sound.layers) scheduleLayer(target, sound, layer, startAt);
      if (sound.noise) scheduleNoise(target, sound, startAt);
      state.unlocked = true;
      return { played: true, reason: 'ok' };
    }

    /**
     * 播放一个音效。永远返回对象，永远不抛错。
     * @param {string} name
     * @param {object} [overrides] 临时覆盖 { volume, hour, hidden, enabled, dnd }
     */
    function play(name, overrides) {
      const sound = SOUNDS[name];
      const extra = overrides && typeof overrides === 'object' ? overrides : {};
      if (!sound) {
        state.lastReason = 'unknown';
        return { played: false, reason: 'unknown', name: String(name || '') };
      }
      const gate = resolveGate({
        enabled: extra.enabled === undefined ? state.enabled : extra.enabled,
        dnd: extra.dnd === undefined ? state.dnd : extra.dnd,
        reducedMotion: extra.reducedMotion === undefined ? state.reducedMotion : extra.reducedMotion,
        hidden: extra.hidden === undefined ? hiddenOf() : extra.hidden,
        hour: extra.hour === undefined ? hourOf() : extra.hour,
        available: state.available,
      });
      if (!gate.allowed) {
        state.lastReason = gate.reason;
        return { played: false, reason: gate.reason, name: sound.id };
      }

      const at = Number(now()) || 0;
      const gap = sound.minGapMs || DEFAULTS.minGapMs;
      const previous = lastAt.get(sound.id) || 0;
      if (previous && at - previous < gap) {
        state.lastReason = 'rate-limited';
        return { played: false, reason: 'rate-limited', name: sound.id };
      }

      let result;
      try {
        if (extra.volume !== undefined) {
          state.volume = clamp(extra.volume, 0, 1);
        }
        result = synth(sound.id, sound);
      } catch {
        state.errors += 1;
        state.lastReason = 'error';
        return { played: false, reason: 'error', name: sound.id };
      }
      state.lastReason = result.reason;
      if (!result.played) return { played: false, reason: result.reason, name: sound.id };
      lastAt.set(sound.id, at);
      state.plays += 1;
      state.lastPlayedAt = at;
      state.lastSound = sound.id;
      return { played: true, reason: 'ok', name: sound.id, duration: sound.duration };
    }

    /** 用户手势里调用一次：真正把 AudioContext 解锁（懒创建 + resume）。 */
    function unlock() {
      const target = ensureContext();
      if (!target) return false;
      if (typeof target.state === 'string' && target.state !== 'running' && typeof target.resume === 'function') {
        try {
          const pending = target.resume();
          if (pending && typeof pending.then === 'function') pending.catch(() => {});
        } catch {
          return false;
        }
      }
      state.unlocked = true;
      return true;
    }

    function configure(patch) {
      const next = patch && typeof patch === 'object' ? patch : {};
      if (next.enabled !== undefined) state.enabled = !!next.enabled;
      if (next.dnd !== undefined) state.dnd = !!next.dnd;
      if (next.reducedMotion !== undefined) state.reducedMotion = !!next.reducedMotion;
      if (next.volume !== undefined) state.volume = clamp(next.volume, 0, 1);
      if (next.audioContext && typeof next.audioContext === 'object') {
        ctx = next.audioContext;
        state.available = true;
        state.unlocked = ctx.state === 'running' || ctx.state === undefined;
      }
      return getState();
    }

    function getState() {
      return {
        version: VERSION,
        enabled: state.enabled,
        dnd: state.dnd,
        reducedMotion: state.reducedMotion,
        volume: state.volume,
        available: state.available,
        unlocked: state.unlocked,
        plays: state.plays,
        lastReason: state.lastReason,
        lastSound: state.lastSound,
        lastPlayedAt: state.lastPlayedAt,
        errors: state.errors,
        ctxState: ctx && typeof ctx.state === 'string' ? ctx.state : 'none',
        quiet: isQuietHour(hourOf()),
      };
    }

    return {
      version: VERSION,
      play,
      unlock,
      configure,
      setEnabled: (value) => configure({ enabled: value }).enabled,
      setDnd: (value) => configure({ dnd: value }).dnd,
      setVolume: (value) => configure({ volume: value }).volume,
      getState,
      isAvailable: () => {
        if (ctx) return state.available !== false;
        return typeof ctor === 'function';
      },
    };
  }

  // 浏览器里的默认单例：pet.js 只需 window.LumiPetSfx.defaultSfx()。
  let shared = null;
  function defaultSfx() {
    if (shared) return shared;
    shared = createSfx({
      reducedMotion:
        typeof root.matchMedia === 'function' && root.matchMedia('(prefers-reduced-motion: reduce)').matches,
      hidden: () => typeof root.document !== 'undefined' && !!root.document.hidden,
    });
    return shared;
  }

  return {
    VERSION,
    QUIET_HOURS,
    DEFAULTS,
    SOUNDS,
    SOUND_NAMES,
    describeSounds,
    isQuietHour,
    resolveGate,
    createSfx,
    defaultSfx,
  };
});