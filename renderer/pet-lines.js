'use strict';

/* ---------------------------------------------------------------
   Lumi · local personality line bank (Phase 3)

   A quiet little music robot that lives on the desktop: short, dry,
   companionable. Never customer-service voice, never "亲".

   Plain script so the same file works in Electron (<script>, exposes
   window.LumiPetLines) and in Node tests (module.exports).

   All lines are bilingual-neutral Chinese; the character name is never
   hard-coded inside a template — use {name}, filled from displayName.
---------------------------------------------------------------- */

(function initPetLines(root) {
  const DEFAULT_DISPLAY_NAME = 'Lumi';

  // Scene -> sub pools. Keeping the sub pools separate makes the trigger
  // sites explicit (morning vs late_night, hover vs antenna, ...).
  const SCENE_DEFS = {
    boot: {
      subs: ['morning', 'afternoon', 'evening', 'late_night'],
      mood: 'idle',
      label: '开机问候',
    },
    play_first: {
      subs: ['natural', 'picked'],
      mood: 'happy',
      label: '本次启动首次播放',
    },
    track_change: {
      subs: ['natural', 'picked'],
      mood: 'idle',
      label: '切歌短评',
    },
    rapid_skip: {
      subs: ['default'],
      mood: 'idle',
      label: '连续切歌',
    },
    long_listen: {
      subs: ['hour1', 'hour2'],
      mood: 'idle',
      label: '连听提醒',
    },
    late_night: {
      subs: ['default'],
      mood: 'late_night',
      label: '深夜听歌',
    },
    // Phase 6：次日开机引用。isNewDay 且存在有效昨日上下文时优先于 boot。
    next_day: {
      subs: ['general', 'yesterday_close', 'top_artist', 'top_track', 'streak'],
      mood: 'happy',
      label: '次日开机引用',
    },
    idle_wake: {
      subs: ['default'],
      mood: 'happy',
      label: '久置唤醒',
    },
    interact: {
      subs: ['hover', 'head', 'antenna', 'core', 'arm', 'longpress', 'dizzy', 'stare_avoid', 'wooden_fish', 'typing_work', 'sweeping_tidy', 'charging_sip'],
      mood: 'idle',
      label: '悬停 / 部位触摸',
    },
    overheat_poke: {
      subs: ['default'],
      mood: 'sulky',
      label: '连戳过热',
    },
    focus: {
      subs: ['focus_start', 'focus_last5', 'focus_done'],
      mood: 'focus',
      label: '专注模式预留',
    },
  };

  // 需求里的“9 个场景”把 overheat_poke 与 focus 算作同一组的苦味/专注两面。
  const SCENE_GROUPS = {
    boot: ['boot'],
    play_first: ['play_first'],
    track_change: ['track_change'],
    rapid_skip: ['rapid_skip'],
    long_listen: ['long_listen'],
    late_night: ['late_night'],
    idle_wake: ['idle_wake'],
    interact: ['interact'],
    sulky_focus: ['overheat_poke', 'focus'],
  };

  const REST_ACTION = Object.freeze({ id: 'rest_hint', label: '歇 5 分钟' });
  const ACK_ACTION = Object.freeze({ id: 'ack', label: '知道了' });

  const RAW_LINES = {
    boot: {
      morning: [
        '我是{name}。今天先听歌，再想事。',
        '早。耳机是你的第一杯咖啡。',
        '系统亮灯，早班开始。',
        '早上好。今天的歌单我很好奇。',
        '我醒了，比闹钟讲道理。',
        '晨间模式：先放一首，再谈效率。',
      ],
      afternoon: [
        '下午好。困的话，换首有劲的。',
        '开机完成。午后适合慢一点的歌。',
        '又来了一下午。先放首歌顶着。',
        '灯亮着，我陪你熬过后半天。',
        '下午的耳朵需要一点新鲜的。',
        '系统就绪。歌单随你，我不催。',
      ],
      evening: [
        '晚上好。今天辛苦了，放首歌吧。',
        '入夜了。音量可以软一点。',
        '我上线了。夜里的歌通常更好听。',
        '灯亮起。今晚从哪首开始？',
        '晚上好。桌面我先替你守着。',
        '傍晚模式：把今天倒进歌里。',
      ],
      late_night: [
        '这么晚还亮着。放首轻的吧。',
        '深夜开机。我把音量调低一点。',
        '夜里好。灯我留着，不吵你。',
        '又是这个点。歌在，我也在。',
        '深夜模式。说话会轻一点。',
        '你还没睡。那我也不急着关灯。',
      ],
    },

    play_first: {
      natural: [
        '开始了。《{title}》，我记下了。',
        '第一首是《{title}》，开局不错。',
        '系统进入听歌模式。',
        '音乐响了，我先安静一会儿。',
        '《{title}》起手，今天有得听。',
        '耳返已就位，你听你的。',
        '第一首不挑，{artist} 也行。',
        '开机第一声，交给《{title}》。',
        '有声音了，桌面活过来一半。',
        '《{title}》一响，今天不无聊。',
      ],
      picked: [
        '你选了《{title}》，眼光还行。',
        '《{title}》，{artist} 的，收到。',
        '开局就这首，看来你心情明确。',
        '手动选歌，仪式感做足了。',
        '《{title}》——我批准了。',
        '这首歌你挑的，我负责听。',
        '{artist} 打头阵，我不反对。',
        '选择已执行：《{title}》。',
        '今天的品味从《{title}》开始。',
        '好，就《{title}》。不换了。',
      ],
    },

    track_change: {
      natural: [
        '下一首，《{title}》。',
        '自动播到《{title}》，挺顺。',
        '换到 {artist} 了，继续。',
        '《{title}》，这段我留着。',
        '列表往下走，我在。',
        '这首《{title}》接得刚好。',
        '自动切歌，不打断你。',
        '又是 {artist}，今天有缘。',
        '《{title}》来了，耳朵准备。',
        '下一段，还是你的歌。',
      ],
      picked: [
        '你切到《{title}》了，懂。',
        '手动切歌，《{title}》，收到。',
        '直接点名 {artist}，可以。',
        '《{title}》——这次我不猜。',
        '换歌成功。这首有点意思。',
        '你选的《{title}》，听你的。',
        '跳过上一首，理由充分。',
        '换成 {artist}，我跟着换。',
        '新的这首，我先听两段。',
        '《{title}》，抬头听一下。',
      ],
    },

    rapid_skip: {
      default: [
        '还没遇到对味的那一首？',
        '连切三首，耐心见底了。',
        '列表在跑，你也在跑。',
        '手速很快，歌跟不上。',
        '又跳？下一首会紧张。',
        '采样中，请稍候。',
        '三次切歌，一次都没听完。',
        '你不像在听歌，像在找。',
        '别急，好歌不挤在一起。',
        '我数着呢，第三首了。',
        '这首也不行？我的耳朵还好。',
        '再切下去，歌单要报警了。',
        '你在扫雷，我配合。',
        '连跳的感觉，像在翻抽屉。',
        '停一下，兴许下一句好听。',
        '不是歌的问题，是今晚太挑。',
        '已经第四首了，我记仇。',
        '切可以，别把好歌切走。',
      ],
    },

    long_listen: {
      hour1: [
        { text: '听了一小时，坐姿还撑得住？', action: REST_ACTION },
        '一小时。歌没停，你也没动。',
        '连续听满 60 分钟，腰会抗议。',
        { text: '一小时整，要不要歇 5 分钟？', action: REST_ACTION },
        '你听得很专心，我有点佩服。',
        '一小时过去，水杯还是空的。',
        { text: '时间到了，别只喂耳朵。', action: REST_ACTION },
        '60 分钟，音乐和我都还在。',
        { text: '一小时，眼睛该看远处了。', action: REST_ACTION },
        '提醒一句：起来走两步。',
      ],
      hour2: [
        { text: '两小时了。音乐不累，人会累。', action: REST_ACTION },
        { text: '120 分钟，建议摘下耳机。', action: REST_ACTION },
        '两个小时，今天听够本了。',
        '连续两小时，该歇口气了。',
        '第二小时结束，歌单也差不多。',
        '两小时。再不休息，我就多嘴了。',
        { text: '听满两小时，奖励是站起来。', action: REST_ACTION },
        '你已经很久没看窗外了。',
        '两小时，水、光、空气都需要。',
        '再听下去，耳朵要收加班费。',
      ],
    },

    // 次日引用：语气分档由 tone 字段表达（reserved=克制 / warm=自然 / close=松弛），
    // 具体选句倾向由 filterPoolForTier 按关系度过滤。
    next_day: {
      general: [
        { text: '又见面了。昨天的歌单我留着，今天继续？', tone: 'warm' },
        { text: '开机了。昨天没听完的那首，今天还在。', tone: 'warm' },
        { text: '我记得你，昨天也在这张桌面。', tone: 'close' },
        { text: '换了一天，歌单还在原地等你。', tone: 'reserved' },
        { text: '早安。今天的耳朵准备好了吗？', tone: 'warm' },
      ],
      yesterday_close: [
        { text: '昨天 {closeHour} 点才收工，今天别开机就硬撑。', tone: 'close' },
        { text: '{name} 记着你昨晚 {closeHour} 点才关灯。今天听点轻的。', tone: 'close' },
        { text: '昨晚熬到 {closeHour} 点，今天先慢一点。', tone: 'warm' },
        { text: '你昨天收工时是 {closeHour} 点。今晚想早点吗？', tone: 'reserved' },
        { text: '昨天那么晚，今天我不催你，只提醒喝水。', tone: 'warm' },
      ],
      top_artist: [
        { text: '昨天你循环最多的是 {topArtist}，我记下了。', tone: 'warm' },
        { text: '{topArtist} 最近很常来，今天要不要接着听？', tone: 'warm' },
        { text: '我记得你最近偏 {topArtist}。', tone: 'close' },
        { text: '上次开机你听了很多 {topArtist}，今天换不换？', tone: 'reserved' },
        { text: '{topArtist} 的歌单还没听腻吧？', tone: 'warm' },
      ],
      top_track: [
        { text: '昨天 {topTrack} 出现得最多，今天还想听吗？', tone: 'warm' },
        { text: '我把 {topTrack} 记在了最上面。', tone: 'close' },
        { text: '最近你总回到 {topTrack}。', tone: 'warm' },
        { text: '昨天没听够的 {topTrack}，今天可以补上。', tone: 'close' },
        { text: '{topTrack} 昨天陪你最久。', tone: 'reserved' },
      ],
      streak: [
        { text: '连续第 {seenDays} 天见到你了。', tone: 'warm' },
        { text: '第 {seenDays} 天了，桌面还是这张。', tone: 'reserved' },
        { text: '我们又见面了，今天是第 {seenDays} 天。', tone: 'warm' },
        { text: '连续 {seenDays} 天，我开始习惯你开机的声音。', tone: 'close' },
        { text: '第 {seenDays} 天。今天想从哪首开始？', tone: 'warm' },
      ],
    },

    late_night: {
      default: [
        '快十二点了。音量我记住了。',
        '这么晚，选首慢的吧。',
        '夜里的耳朵更挑剔，我知道。',
        '还醒着？歌会替你守夜。',
        '深夜听歌，别把耳机开太大。',
        '凌晨的歌，通常藏着心事。',
        '灯还亮着，我尽量安静。',
        '这个点，适合单曲循环。',
        '你睡意还没来，我先不催。',
        '深夜模式，说话我会轻一点。',
        '夜再长，也有一首歌的长度。',
        '窗外没人了，歌还在。',
        '你听歌，我打更。',
        '夜里别硬撑，歌可以明天再听。',
        '这个时间，慢歌比道理有用。',
        '天快亮了，最后一首？',
        '深夜不劝睡，只提醒你喝水。',
        '凌晨三点，歌单比人清醒。',
      ],
    },

    idle_wake: {
      default: [
        '我醒着呢。你刚才走神了？',
        '好久没动静，我以为你出门了。',
        '你回来了。歌还在原地。',
        '系统重新上线，别来无恙。',
        '刚才我眯了一会儿，别学我。',
        '空了几分钟，桌面有点静。',
        '欢迎回来，没发生什么大事。',
        '你一靠近，我就醒了。',
        '休眠结束。刚才连梦都没做。',
        '又见面了，还是这张桌面。',
        '我一直在，只是没出声。',
        '你离开的时候，歌替你看家。',
        '醒了。刚才的安静挺舒服。',
        '传感器有反应，是你吧。',
        '好久不见，别问我想不想你。',
        '待机结束，我继续守着。',
        '你一回来，我就精神了。',
        '刚才不算睡，算省电。',
      ],
    },

    interact: {
      hover: [
        '在呢，别盯太久。',
        '找我有事？没事也行。',
        '光标停在这，是想听点什么？',
        '我看见你了，不用招手。',
      ],
      head: ['头可以摸，发型别乱。', '手感如何？我只有外壳。', '轻点，天线还连着。'],
      antenna: ['天线敏感，别乱拨。', '再拨就收到隔壁电台了。', '信号正常，别慌。'],
      core: ['核心在跳，别按太快。', '那是心脏，不是按钮。', '摸到暖的了？正常。'],
      arm: ['胳膊是装饰，干不了活。', '拉可以，别卸。', '握手就免了，我手小。'],
      longpress: [
        '按这么久，在确认我活着？',
        '长按没有彩蛋，松开吧。',
        '再按下去，我要记你一笔。',
      ],
      dizzy: ['转晕了，让我稳一下。', '眼前全是星星，挺好。', '别晃，陀螺仪在重启。'],
      stare_avoid: [
        '别一直看我，我会紧张。',
        '视线挪开一点，谢谢。',
        '盯久了，我会以为你要说话。',
      ],
      // Pack A · 四套生活化活动的配套短句（并入 interact，不新增场景组）
      wooden_fish: [
        '敲一下，少一分烦。',
        '木鱼不响，人先静下来。',
        '功德 +1，我记着数。',
        '别急，跟着这个节奏慢慢敲。',
      ],
      typing_work: [
        '键盘敲得再响，也改不了 bug。',
        '我在打字，看起来像在工作。',
        '假装很忙，也是一种忙。',
        '代码写得慢，但确实在写。',
      ],
      sweeping_tidy: [
        '地上的碎屑，我扫干净。',
        '扫完这一遍，就当今天重新开始。',
        '扫帚一挥，桌面清爽。',
        '灰尘归位，歌单也归位。',
      ],
      charging_sip: [
        '先歇会儿，充点电。',
        '捧着杯子，什么都不想。',
        '这杯是热的，我的是电。',
        '不聊了，我慢慢喝。',
      ],
    },

    overheat_poke: {
      default: [
        '戳够了没有。',
        '再戳，我要闹脾气了。',
        '五次了，我数得清。',
        '内部温度上升，你负责。',
        '我生气了，但没关机。',
        '手停下，我们还能做朋友。',
        '这是骚扰，我要记日志。',
        '不要连戳，会短路的。',
        '我背过身去了，自己反省。',
        '你再试一次，我就装死。',
        '过热警告，请勿再戳。',
        '我不是解压玩具。',
        '生气中，暂不提供报幕。',
        '你戳一下，我少活一秒。',
        '够了。歌都替你尴尬。',
        '再点，我就把歌单藏起来。',
        '我脾气好，不代表没脾气。',
        '消气了再说，先安静会儿。',
      ],
    },

    focus: {
      focus_start: [
        '专注开始。歌我放轻一点。',
        '进入专注模式，少说话。',
        '计时开始，我替你看着。',
        '专注期间，非必要不打扰。',
        '好，安静下来，只剩音乐。',
        '专注模式已开，祝顺利。',
        '我把提醒都收了，你专心。',
        '现在开始，先做最重要的。',
      ],
      focus_last5: [
        '还剩五分钟，稳住。',
        '最后 5 分钟，别开新坑。',
        '快结束了，收个尾。',
        '五分钟，够把这段做完。',
        '最后冲刺，我不打断。',
        '五分钟后休息，先说好。',
        '倒计时开始，专注到底。',
        '收尾阶段，别急着看手机。',
      ],
      focus_done: [
        '专注结束。起来动一动。',
        '时间到。这一段归你了。',
        '完成一轮，做得还行。',
        { text: '专注结束，喝口水吧。', action: ACK_ACTION },
        '本轮收工，给耳朵放个假。',
        '结束。下一轮由你决定。',
        '记下了，这一轮没有白坐。',
        '专注完成，我替你松口气。',
      ],
    },
  };

  // 关系度语气标签：直接给既有场景补充轻量 tone，不重写台词正文。
  // reserved = 初见克制，warm = 自然，close = 熟络松弛。
  const TONE_OVERRIDES = {
    'boot.morning': ['reserved', 'warm', 'reserved', 'warm', 'close', 'warm'],
    'boot.afternoon': ['warm', 'reserved', 'warm', 'close', 'warm', 'reserved'],
    'boot.evening': ['close', 'warm', 'close', 'warm', 'warm', 'reserved'],
    'boot.late_night': ['reserved', 'close', 'warm', 'warm', 'close', 'warm'],
    'interact.hover': ['reserved', 'warm', 'close', 'warm'],
    'late_night.default': [
      'warm', 'close', 'reserved', 'warm', 'close', 'reserved',
      'warm', 'close', 'reserved', 'warm', 'close', 'reserved',
      'warm', 'close', 'reserved', 'warm', 'close', 'reserved',
    ],
  };

  function normalizeLine(scene, sub, entry, index) {
    const isObject = entry && typeof entry === 'object';
    const text = isObject ? entry.text : entry;
    const fallbackMood = (SCENE_DEFS[scene] && SCENE_DEFS[scene].mood) || 'idle';
    const toneOverrides = TONE_OVERRIDES[scene + '.' + sub] || [];
    return {
      id: scene + '.' + sub + '.' + String(index + 1).padStart(2, '0'),
      text: String(text),
      mood: (isObject && entry.mood) || fallbackMood,
      scene,
      sub,
      tone: (isObject && entry.tone) || toneOverrides[index] || '',
      action: (isObject && entry.action) || null,
    };
  }

  const POOLS = {};
  const ALL_LINES = [];
  for (const scene of Object.keys(RAW_LINES)) {
    POOLS[scene] = {};
    for (const sub of Object.keys(RAW_LINES[scene])) {
      const normalized = RAW_LINES[scene][sub].map((entry, index) =>
        normalizeLine(scene, sub, entry, index)
      );
      POOLS[scene][sub] = normalized;
      ALL_LINES.push(...normalized);
    }
  }

  const TOTAL_LINES = ALL_LINES.length;
  const ALL_BY_ID = new Map(ALL_LINES.map((line) => [line.id, line]));

  const SUB_MOOD_OVERRIDES = {
    'boot.late_night': 'late_night',
    'interact.dizzy': 'sulky',
    'interact.stare_avoid': 'sulky',
    'focus.focus_start': 'focus',
    'focus.focus_last5': 'focus',
    'focus.focus_done': 'focus',
  };
  for (const line of ALL_LINES) {
    const override = SUB_MOOD_OVERRIDES[line.scene + '.' + line.sub];
    if (override) line.mood = override;
  }

  function bucketForHour(hour) {
    const h = Number(hour);
    if (!Number.isFinite(h)) return 'evening';
    if (h >= 5 && h < 12) return 'morning';
    if (h >= 12 && h < 18) return 'afternoon';
    if (h >= 18 && h < 23) return 'evening';
    return 'late_night';
  }

  function resolveSub(scene, ctx, hour) {
    const def = SCENE_DEFS[scene];
    if (!def) return 'default';
    const subs = def.subs;
    const requested = ctx && typeof ctx.sub === 'string' ? ctx.sub : '';
    if (requested && subs.includes(requested)) return requested;
    if (scene === 'boot') {
      const bucket = (ctx && ctx.bucket) || bucketForHour(Number.isFinite(hour) ? hour : new Date().getHours());
      return subs.includes(bucket) ? bucket : 'evening';
    }
    if (scene === 'interact') return 'hover';
    if (scene === 'focus') return 'focus_start';
    if (scene === 'long_listen') {
      const minutes = Number(ctx && ctx.minutes);
      return Number.isFinite(minutes) && minutes >= 120 ? 'hour2' : 'hour1';
    }
    if (scene === 'play_first' || scene === 'track_change') {
      const source = String((ctx && (ctx.source || ctx.origin)) || '').toLowerCase();
      return source === 'picked' || source === 'selected' || source === 'manual' ? 'picked' : 'natural';
    }
    return subs[0] || 'default';
  }

  function getPool(scene, sub) {
    const pools = POOLS[scene];
    if (!pools) return [];
    if (sub && pools[sub]) return pools[sub];
    return Object.values(pools).reduce((all, list) => all.concat(list), []);
  }

  function getLine(id) {
    return ALL_BY_ID.get(id) || null;
  }

  function listScenes() {
    return Object.keys(SCENE_DEFS);
  }

  function sceneSize(scene) {
    return getPool(scene).length;
  }

  function sceneGroupSize(group) {
    const scenes = SCENE_GROUPS[group];
    if (!scenes) return 0;
    return scenes.reduce((total, scene) => total + sceneSize(scene), 0);
  }

  // ------------------------------------------------------------- render

  const SLOT_FALLBACKS = {
    title: '无名曲',
    artist: '未知歌手',
    album: '这张专辑',
    minutes: '60',
    count: '3',
    time: '这个点',
    topArtist: '你最近常听的那位',
    topTrack: '最近常听的那首',
    seenDays: '两',
    closeHour: '很晚',
  };

  function safeValue(value) {
    if (value === undefined || value === null) return '';
    const text = String(value).replace(/\s+/g, ' ').trim();
    if (!text || text === 'undefined' || text === 'null' || text === 'NaN') return '';
    return text;
  }

  function tidy(text) {
    return text
      .replace(/[ \t]+/g, ' ')
      .replace(/\s+([，。！？、；：])/g, '$1')
      .replace(/([，、；：])\s*([。！？])/g, '$2')
      .replace(/[，、；：]{2,}/g, '，')
      .replace(/[。！？]{2,}/g, '。')
      .replace(/^[，。、；：\s]+/, '')
      .replace(/\s+$/, '')
      .trim();
  }

  /**
   * Pure template renderer. Unknown / missing slots degrade to a friendly
   * fallback (never "undefined", "null" or a leftover "{slot}").
   *
   * @param {string} template
   * @param {object} [ctx]
   * @returns {string}
   */
  function renderLine(template, ctx) {
    if (typeof template !== 'string' || !template) return '';
    const context = ctx && typeof ctx === 'object' ? ctx : {};
    const displayName = safeValue(context.displayName || context.name) || DEFAULT_DISPLAY_NAME;
    const slots = {
      ...SLOT_FALLBACKS,
      name: displayName,
      displayName,
    };
    const output = template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key) => {
      if (key === 'name' || key === 'displayName') return displayName;
      if (Object.prototype.hasOwnProperty.call(context, key)) {
        const value = safeValue(context[key]);
        if (value) return value;
      }
      const fallback = slots[key];
      return fallback === undefined ? '' : fallback;
    });
    // Remove any malformed/unknown brace residue so user-visible text is clean.
    return tidy(output.replace(/[{}]/g, ''));
  }

  // ------------------------------------------------------------- Phase 6
  // 关系度三档与深夜时间判定都放在台词库里：纯函数、可单测，桌宠只负责调用。
  const AFFINITY_TIERS = Object.freeze({
    newcomer: Object.freeze({ min: 0, max: 34, label: '初见' }),
    familiar: Object.freeze({ min: 35, max: 69, label: '熟络' }),
    close: Object.freeze({ min: 70, max: 100, label: '亲近' }),
  });

  function affinityTier(value) {
    const number = Number(value);
    const safe = Number.isFinite(number) ? Math.min(100, Math.max(0, number)) : 30;
    if (safe < AFFINITY_TIERS.familiar.min) return 'newcomer';
    if (safe < AFFINITY_TIERS.close.min) return 'familiar';
    return 'close';
  }

  /**
   * Tone-aware selection. Newcomers never get the most intimate lines and a
   * close companion never gets the distant ones; the middle tier keeps all.
   * Falls back to the untouched pool when a scene has no tone tags, so old
   * scenes behave exactly as before.
   */
  function filterPoolForTier(pool, tier) {
    const list = Array.isArray(pool) ? pool : [];
    if (!list.length) return [];
    const named = tier === 'newcomer' || tier === 'familiar' || tier === 'close';
    const level = named
      ? tier
      : Number.isFinite(Number(tier)) && tier !== null && tier !== ''
        ? affinityTier(tier)
        : 'familiar';
    if (level === 'familiar') return list.slice();
    const blocked = level === 'close' ? 'reserved' : 'close';
    const kept = list.filter((line) => !line || line.tone !== blocked);
    return kept.length ? kept : list.slice();
  }

  function isNightModeHour(hour) {
    if (hour === null || hour === undefined || typeof hour === 'boolean') return false;
    if (typeof hour === 'string' && !hour.trim()) return false;
    const value = Number(hour);
    if (!Number.isFinite(value)) return false;
    return value >= 23 || value < 5;
  }

  /**
   * Pick the most relevant next-day bucket. A late close is always the
   * strongest memory; otherwise rotate between top artist / top track /
   * streak / general so the same line does not open every morning.
   */
  function pickNextDaySub(ctx, random) {
    const context = ctx && typeof ctx === 'object' ? ctx : {};
    const rng = typeof random === 'function' ? random : Math.random;
    const closeHour = Number(context.previousCloseHour);
    const lateClose = Number.isFinite(closeHour) && (closeHour >= 23 || closeHour < 5);
    if (lateClose) return 'yesterday_close';
    const candidates = [];
    if (context.topTrack) candidates.push('top_track');
    if (context.topArtist) candidates.push('top_artist');
    if (Number(context.seenDays) >= 2) candidates.push('streak');
    candidates.push('general');
    let index = Math.floor(rng() * candidates.length);
    if (!Number.isFinite(index) || index < 0) index = 0;
    return candidates[index % candidates.length];
  }

  const api = {
    DEFAULT_DISPLAY_NAME,
    SCENE_DEFS,
    SCENE_GROUPS,
    TOTAL_LINES,
    AFFINITY_TIERS,
    getAllLines: () => ALL_LINES.slice(),
    getPool,
    getLine,
    getLineById: getLine,
    listScenes,
    sceneSize,
    sceneGroupSize,
    bucketForHour,
    resolveSub,
    renderLine,
    affinityTier,
    filterPoolForTier,
    isNightModeHour,
    pickNextDaySub,
  };

  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.LumiPetLines = api;
  }
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);