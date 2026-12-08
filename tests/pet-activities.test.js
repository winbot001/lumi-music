'use strict';

/* ---------------------------------------------------------------
   Pack A · 生活化道具待机库 / WebAudio 轻拟声 / 短记忆对话

   这里覆盖四类"不启动 Electron 也能验"的契约：
   1. 道具层 DOM 与 CSS：纯矢量、默认隐藏、只认四个 activity Stance；
   2. pet-sfx：6 种 35~90ms 微音效 + 统一门控（enabled / dnd / 深夜 /
      hidden / AudioContext 未解锁），任何环境都不抛错；
   3. 导演：低频进入生活活动并遵守 LRU 冷却；
   4. 渲染层接线：onPetActivity / onPetSettings / 木鱼手敲 / preview 调试栏。
--------------------------------------------------------------- */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const lib = require('../renderer/pet-motion-library.js');
const directorModule = require('../renderer/pet-director.js');
const sfxModule = require('../renderer/pet-sfx.js');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const HTML = read('renderer/pet.html');
const CSS = read('renderer/pet.css');
const PET_JS = read('renderer/pet.js');
const MOTION_JS = read('renderer/pet-motion.js');

const ACTIVITIES = ['wooden_fish', 'typing_work', 'sweeping_tidy', 'charging_sip'];
const PROP_CLASSES = ['prop-wooden-fish', 'prop-typing', 'prop-sweeping', 'prop-charging'];

function seeded(seed = 20260501) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function propLayerBlock() {
  const start = HTML.indexOf('<g id="propLayer"');
  assert.ok(start >= 0, 'pet.html 必须有 <g id="propLayer">');
  const end = HTML.indexOf('</svg>', start);
  assert.ok(end > start, 'propLayer 必须在 <svg> 内闭合');
  return HTML.slice(start, end);
}

function propBodyBlock() {
  const block = propLayerBlock();
  const defsEnd = block.indexOf('</defs>');
  return defsEnd >= 0 ? block.slice(defsEnd + '</defs>'.length) : block;
}

function cssPackA() {
  const marker = 'Pack A · life props';
  const start = CSS.indexOf(marker);
  assert.ok(start >= 0, 'pet.css 必须有 Pack A 道具层段落');
  return CSS.slice(start);
}

// ---------------------------------------------------------------- 道具层 DOM

test('prop layer is a hidden, pure-vector group inside the pet svg', () => {
  const block = propLayerBlock();
  assert.match(block, /data-prop="none"/, '道具层默认标记 none');
  assert.equal((HTML.match(/id="propLayer"/g) || []).length, 1, 'propLayer 只出现一次');
  // 脚本顺序：pet-sfx.js 必须先于 pet-motion.js 加载。
  const sfxAt = HTML.indexOf('src="pet-sfx.js"');
  const motionAt = HTML.indexOf('src="pet-motion.js"');
  assert.ok(sfxAt > 0, 'pet.html 必须引入 pet-sfx.js');
  assert.ok(motionAt > sfxAt, 'pet-sfx.js 必须在 pet-motion.js 之前');

  for (const cls of PROP_CLASSES) {
    assert.ok(block.includes('class="prop ' + cls + '"'), '缺少道具 ' + cls);
  }
  // 纯矢量：没有位图、没有滤镜、没有外部音频。
  assert.doesNotMatch(block, /<image|feGaussianBlur|feDropShadow|\.png|\.jpg/i);
  assert.doesNotMatch(block, /new Audio|\.mp3|\.wav|\.ogg/i);
});

test('props sit below the face so the eye-core and visor stay unobstructed', () => {
  const body = propBodyBlock();
  // rect / text / use 的 y 坐标、circle / ellipse 的 cy 坐标都必须在脸部以下。
  const yValues = [...body.matchAll(/<(?:rect|text|use)\b[^>]*\by="(-?[\d.]+)"/g)].map((m) => Number(m[1]));
  assert.ok(yValues.length > 10, '道具层应该有足够多的矢量节点');
  for (const value of yValues) assert.ok(value >= 200, '道具节点切到脸部了: y=' + value);

  // holo-halo 用 group transform 定位，自身 cx/cy 为 0，单独排除后再查一遍。
  const withoutHalo = body.replace(/<g class="holo-halo"[\s\S]*?<\/g>/, '');
  const cyValues = [...withoutHalo.matchAll(/<(?:circle|ellipse)\b[^>]*\bcy="(-?[\d.]+)"/g)].map((m) => Number(m[1]));
  assert.ok(cyValues.length > 5);
  for (const value of cyValues) assert.ok(value >= 200, '道具圆心切到脸部了: cy=' + value);

  // 眼条/眼芯的坐标不属于道具层，道具层也不引用它们。
  assert.doesNotMatch(body, /eye-core|eye-cyan|\.eyes\b/);
});

// ---------------------------------------------------------------- 道具层 CSS

test('cast props are display:none by default and only react to the four stances', () => {
  const css = cssPackA();
  assert.match(css, /#propLayer\s*\{\s*display:\s*none;/);
  assert.match(css, /#propLayer \.prop\s*\{\s*display:\s*none;/);
  for (const id of ACTIVITIES) {
    assert.ok(css.includes('body.stance-' + id + ' #propLayer'), '缺少 ' + id + ' 的显隐规则');
  }
  for (const cls of PROP_CLASSES) {
    assert.ok(css.includes('.' + cls), '缺少 ' + cls + ' 样式');
    // 显隐规则的 specificity 必须压过 `#propLayer .prop { display:none }`。
    assert.ok(
      css.includes('#propLayer .' + cls) || css.includes('.prop:not(.' + cls + ')'),
      cls + ' 的显形规则缺少 #propLayer 前缀，会被默认隐藏规则压死'
    );
  }
  // 睡眠 / 隐藏 / 暂停 / 快照下道具整层消失。
  for (const state of ['body.sleeping', 'body.motion-hidden', 'body.motion-paused', 'body.snap']) {
    assert.ok(css.includes(state + ' #propLayer'), state + ' 未停掉道具层');
  }
});

test('prop keyframes only animate transform / opacity and stop under reduced motion', () => {
  const css = cssPackA();
  const frames = [...css.matchAll(/@keyframes\s+([a-z0-9-]+)\s*\{([\s\S]*?)\n\}/gi)];
  assert.ok(frames.length >= 8, '道具动画关键帧不足: ' + frames.length);
  for (const [, name, body] of frames) {
    const props = [...body.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
    for (const prop of props) {
      assert.ok(['transform', 'opacity'].includes(prop), name + ' 用了非合成属性 ' + prop);
    }
  }
  for (const name of ['prop-fish-bob', 'prop-fish-tap', 'prop-mallet-tap', 'prop-key-glow', 'prop-broom-sweep', 'prop-steam', 'prop-cup-glow', 'merit-rise']) {
    assert.ok(css.includes('@keyframes ' + name), '缺少关键帧 ' + name);
  }
  const media = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.ok(media.includes('#propLayer'), 'reduced-motion 必须停掉道具层');
  assert.match(media, /animation:\s*none\s*!important/);
  // 道具段落里不能出现 filter（发光全部用渐变/透明度实现）。
  const strip = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(strip, /filter\s*:/, '道具段落不允许 filter');
});

// ---------------------------------------------------------------- pet-sfx

test('pet-sfx ships exactly six ultra-short, quiet synthetic sounds', () => {
  assert.deepEqual(sfxModule.SOUND_NAMES, [
    'wooden_fish',
    'pet_head',
    'poke_antenna',
    'type_tap',
    'sweep_whoosh',
    'chime',
  ]);
  for (const sound of sfxModule.describeSounds()) {
    assert.ok(sound.duration >= 35 && sound.duration <= 90, sound.id + ' duration ' + sound.duration);
    assert.ok(sound.gain > 0 && sound.gain <= 0.08, sound.id + ' gain ' + sound.gain);
    assert.ok(sound.layers >= 1, sound.id + ' needs layers');
    assert.ok(sound.minGapMs >= 40, sound.id + ' needs a rate limit');
  }
  // 零外部资源：没有任何音频文件 / 网络请求 / 内联 base64。
  const src = read('renderer/pet-sfx.js');
  assert.doesNotMatch(src, /fetch\(|XMLHttpRequest|\.mp3|\.wav|\.ogg|data:audio/);
  assert.match(src, /createOscillator/);
});

test('pet-sfx gate silences disabled / dnd / hidden / quiet hours / locked contexts', () => {
  const table = [
    [{ enabled: false }, 'disabled'],
    [{ hidden: true }, 'hidden'],
    [{ dnd: true }, 'dnd'],
    [{ reducedMotion: true }, 'reduced-motion'],
    [{ hour: 23 }, 'quiet-hours'],
    [{ hour: 0 }, 'quiet-hours'],
    [{ hour: 5 }, 'quiet-hours'],
    [{ available: false }, 'unavailable'],
    [{ locked: true }, 'locked'],
  ];
  for (const [input, reason] of table) {
    assert.deepEqual(sfxModule.resolveGate(input), { allowed: false, reason }, JSON.stringify(input));
  }
  assert.deepEqual(sfxModule.resolveGate({ hour: 6 }), { allowed: true, reason: 'ok' });
  assert.deepEqual(sfxModule.resolveGate({ hour: 22 }), { allowed: true, reason: 'ok' });
  assert.deepEqual(sfxModule.resolveGate({}), { allowed: true, reason: 'ok' });
  assert.deepEqual(sfxModule.resolveGate(null), { allowed: true, reason: 'ok' });
  for (const hour of [23, 0, 3, 5]) assert.equal(sfxModule.isQuietHour(hour), true, String(hour));
  for (const hour of [6, 12, 18, 22]) assert.equal(sfxModule.isQuietHour(hour), false, String(hour));
});

function fakeAudioContext() {
  const calls = { oscillators: [], gains: [], buffers: 0, starts: 0, stops: 0 };
  class Param {
    constructor() {
      this.log = [];
    }
    setValueAtTime(value, at) {
      this.log.push(['set', value, at]);
      return this;
    }
    linearRampToValueAtTime(value, at) {
      this.log.push(['lin', value, at]);
      return this;
    }
    exponentialRampToValueAtTime(value, at) {
      this.log.push(['exp', value, at]);
      return this;
    }
  }
  const ctx = {
    state: 'running',
    currentTime: 2,
    sampleRate: 44100,
    destination: {},
    resume: () => Promise.resolve(),
    createOscillator() {
      const osc = {
        type: 'sine',
        frequency: new Param(),
        connect() {},
        start(at) {
          calls.starts += 1;
          osc.startedAt = at;
        },
        stop() {
          calls.stops += 1;
        },
      };
      calls.oscillators.push(osc);
      return osc;
    },
    createGain() {
      const gain = { gain: new Param(), connect() {} };
      calls.gains.push(gain);
      return gain;
    },
    createBuffer(_channels, length) {
      calls.buffers += 1;
      return { getChannelData: () => new Float32Array(length) };
    },
    createBufferSource() {
      return { buffer: null, connect() {}, start() {}, stop() {} };
    },
  };
  return { ctx, calls };
}

test('pet-sfx synthesises inside an injected AudioContext without ever throwing', () => {
  const { ctx, calls } = fakeAudioContext();
  const engine = sfxModule.createSfx({ audioContext: ctx, hour: () => 12, now: () => 5000 });
  const result = engine.play('wooden_fish');
  assert.deepEqual({ played: result.played, reason: result.reason }, { played: true, reason: 'ok' });
  assert.equal(calls.oscillators.length, 2, '木鱼 = 低频衰减 + 木击泛音');
  assert.equal(calls.starts, 2);
  const freqs = calls.oscillators.map((osc) => osc.frequency.log[0][1]);
  assert.deepEqual(freqs, [208, 624]);
  // 所有增益都极低：peak <= 0.08。
  for (const gain of calls.gains) {
    for (const entry of gain.gain.log) {
      if (entry[0] === 'lin') assert.ok(entry[1] <= 0.08, 'gain too loud: ' + entry[1]);
    }
  }
  assert.equal(engine.getState().plays, 1);
  assert.equal(engine.getState().lastSound, 'wooden_fish');

  // 噪声层：轻扫有 buffer，但不会抛错。
  assert.equal(engine.play('sweep_whoosh').played, true);
  assert.ok(calls.buffers >= 1);

  // 未知名字 / null 也不抛错。
  assert.equal(engine.play('nope').reason, 'unknown');
  assert.equal(engine.play(null).reason, 'unknown');
});

test('pet-sfx rate limits fast repeats and honours volume / dnd / enabled switches', () => {
  const { ctx } = fakeAudioContext();
  const engine = sfxModule.createSfx({ audioContext: ctx, hour: () => 12, now: () => 9000 });
  assert.equal(engine.play('type_tap').played, true);
  assert.equal(engine.play('type_tap').reason, 'rate-limited');

  engine.setDnd(true);
  assert.equal(engine.play('wooden_fish').reason, 'dnd');
  engine.setDnd(false);
  engine.setEnabled(false);
  assert.equal(engine.play('wooden_fish').reason, 'disabled');
  engine.setEnabled(true);
  assert.equal(engine.play('wooden_fish').played, true);

  engine.setVolume(0);
  assert.equal(engine.getState().volume, 0);
  engine.setVolume(2);
  assert.equal(engine.getState().volume, 1);

  const hiddenEngine = sfxModule.createSfx({ audioContext: ctx, hour: () => 12, hidden: () => true });
  assert.equal(hiddenEngine.play('chime').reason, 'hidden');
});

test('pet-sfx degrades silently without AudioContext or with a broken one', () => {
  const bare = sfxModule.createSfx({ hour: () => 12 });
  const result = bare.play('pet_head');
  assert.equal(result.played, false);
  assert.equal(result.reason, 'unavailable');
  assert.equal(bare.isAvailable(), false);
  assert.doesNotThrow(() => bare.unlock());
  assert.doesNotThrow(() => bare.configure({ enabled: false }));

  class ExplodingContext {
    constructor() {
      throw new Error('no audio hardware');
    }
  }
  const broken = sfxModule.createSfx({ AudioContext: ExplodingContext, hour: () => 12 });
  assert.equal(broken.play('poke_antenna').reason, 'unavailable');
  assert.equal(broken.getState().errors, 0);

  // 上下文存在但节点方法抛错：归类为 error，不冒泡。
  const nasty = {
    state: 'running',
    currentTime: 1,
    sampleRate: 8000,
    destination: {},
    createOscillator() {
      throw new Error('boom');
    },
    createGain() {
      throw new Error('boom');
    },
  };
  const engine = sfxModule.createSfx({ audioContext: nasty, hour: () => 12 });
  assert.equal(engine.play('wooden_fish').reason, 'error');
  assert.equal(engine.getState().errors, 1);
});

// ---------------------------------------------------------------- 导演调度

test('director enters life activities only when allowed, with a long LRU cooldown', () => {
  assert.ok(directorModule.DIRECTOR_LIMITS.activity.chance > 0);
  assert.ok(directorModule.DIRECTOR_LIMITS.activity.chance <= 0.3, '活动必须低频');
  assert.ok(directorModule.DIRECTOR_LIMITS.activity.cooldown[0] >= 120000);

  const director = directorModule.createDirector({ library: lib, rng: seeded(4242) });
  const seen = new Map();
  let now = 0;
  let activities = 0;
  for (let i = 0; i < 240; i += 1) {
    now += 5000;
    const decision = director.choose({ stance: 'calm_float', now, allowActivity: true, activityChance: 1 });
    if (decision.kind !== 'activity') continue;
    activities += 1;
    assert.ok(ACTIVITIES.includes(decision.stance), 'unknown activity ' + decision.stance);
    assert.ok(decision.dwellMs >= 4000, 'activity needs a dwell window');
    const previous = seen.get(decision.stance);
    if (previous !== undefined) {
      assert.ok(now - previous >= directorModule.DIRECTOR_LIMITS.activity.cooldown[0], 'activity repeated too soon');
    }
    seen.set(decision.stance, now);
  }
  assert.ok(activities >= 3, 'director never entered an activity: ' + activities);

  const quiet = directorModule.createDirector({ library: lib, rng: seeded(99) });
  for (let i = 0; i < 300; i += 1) {
    const decision = quiet.choose({ stance: 'calm_float', now: i * 5000, activityChance: 1 });
    assert.notEqual(decision.kind, 'activity', 'allowActivity 未开启时不得进入活动');
  }
});

// ---------------------------------------------------------------- 渲染层接线

test('pet-motion exposes setActivity / tapWoodenFish and drives the prop layer', () => {
  assert.ok(MOTION_JS.includes('setActivity'), 'pet-motion 必须暴露 setActivity');
  assert.ok(MOTION_JS.includes('tapWoodenFish'), 'pet-motion 必须暴露 tapWoodenFish');
  assert.ok(MOTION_JS.includes('stopActivity'));
  assert.ok(MOTION_JS.includes("getElementById('propLayer')"), '必须拿到 #propLayer');
  assert.ok(MOTION_JS.includes('lumi:pet-woodfish-tap'), '敲击要广播给渲染层');
  assert.ok(MOTION_JS.includes('WOODFISH_INTERVAL_MS = 2000'), '自动敲击必须 2.0s 一拍');
  assert.ok(MOTION_JS.includes('allowActivity'), '导演调用必须显式允许活动');
  for (const sound of ['wooden_fish', 'type_tap', 'sweep_whoosh']) {
    assert.ok(MOTION_JS.includes("sfx('" + sound + "')"), '活动循环缺少 ' + sound);
  }
  // 睡眠 / 隐藏时活动循环必须停。
  assert.ok(/function sleep\(\)[\s\S]{0,400}stopActivity/.test(MOTION_JS), 'sleep 必须收掉活动');
  assert.ok(/function pauseAll\(\)[\s\S]{0,300}clearActivityTimer/.test(MOTION_JS), 'pauseAll 必须停掉活动计时器');
});

test('pet.js wires the Pack A contract with zero debug UI outside preview', () => {
  assert.ok(PET_JS.includes('=== Pack A · activities & sfx ==='), '缺少 Pack A 区块');
  assert.ok(PET_JS.includes('onPetActivity'), '必须消费可选的 onPetActivity');
  assert.ok(PET_JS.includes('onPetSettings'), '必须监听 sfxEnabled / dnd');
  assert.ok(PET_JS.includes("reportMemoryInteraction('wooden_fish')"), '敲击必须记功德');
  assert.ok(PET_JS.includes('packATapIntercept'), '木鱼态单击必须拦截播放/暂停');
  assert.ok(PET_JS.includes("startPackActivity('charging_sip'"), '番茄钟 breaking 必须切捧杯');
  assert.ok(PET_JS.includes('手敲一下'), 'preview 调试栏缺手敲按钮');
  assert.ok(PET_JS.includes('生活活动（4）'), 'preview 调试栏缺生活活动分区');
  for (const id of ACTIVITIES) {
    assert.ok(PET_JS.includes("['" + id + "'"), '调试栏缺少活动按钮 ' + id);
  }
  // 正式窗不创建调试节点：所有按钮都挂在 isPreview / debugPanel 里。
  assert.ok(/function mountActivityDebugPanel\(\)\s*\{\s*\n\s*if \(!isPreview \|\| !debugPanel\) return;/.test(PET_JS));
  assert.ok(PET_JS.includes('lumi-PetPhaseA') === false || PET_JS.includes('lumiPetPhaseA'));
});

test('pet-lines ships activity small-talk inside the existing interact scene', () => {
  const lines = require('../renderer/pet-lines.js');
  for (const id of ACTIVITIES) {
    assert.ok(lines.SCENE_DEFS.interact.subs.includes(id), 'interact 缺 sub ' + id);
    const pool = lines.getPool('interact', id);
    assert.ok(pool.length >= 3, id + ' 只有 ' + pool.length + ' 句');
    for (const line of pool) {
      assert.equal(line.scene, 'interact');
      assert.ok(['idle', 'happy'].includes(line.mood), line.id + ' mood ' + line.mood);
      assert.doesNotMatch(line.text, /\{|\}/);
    }
  }
  // 场景组数量保持 9 个（不新开组，避免和别的包冲突）。
  assert.equal(Object.keys(lines.SCENE_GROUPS).length, 9);
});

// ---------------------------------------------------------------- 记忆与对话

test('memory + companion expose a coherent wooden-fish loop', () => {
  const os = require('node:os');
  const { PetMemory } = require('../lib/pet-memory.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-pack-a-'));
  const now = new Date(2026, 4, 12, 15, 0).getTime();
  const memory = new PetMemory({ dir, now });
  assert.equal(memory.data.woodenFishCount, 0);

  const companion = require('../lib/pet-companion.js');
  const context = {
    player: { title: '晴天', artist: '周杰伦', playing: true, hasTrack: true },
    memory: { ...memory.summary(), woodenFishCount: memory.data.woodenFishCount },
    hour: 15,
    rng: () => 0,
  };
  assert.equal(companion.ask('敲了多少下木鱼', context).reply.includes('还没敲过'), true);

  for (let i = 0; i < 3; i += 1) memory.recordInteraction({ kind: 'wooden_fish' });
  assert.equal(memory.data.woodenFishCount, 3);
  const answer = companion.ask('敲了多少下木鱼', { ...context, memory: { ...memory.summary() } });
  assert.equal(answer.reply.includes('3'), true);

  // 活动指令 → 白名单动作 → 渲染层可消费的名字。
  const command = companion.ask('敲会儿木鱼', context);
  assert.equal(command.action, 'activity-wooden-fish');
  assert.ok(companion.PET_ACTIONS.has(command.action));
  assert.equal(PET_JS.includes('activity-wooden-fish') || PET_JS.includes('wooden_fish'), true);
});