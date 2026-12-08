'use strict';

/**
 * LumiMusic · 本地离线伙伴大脑（Phase 7 / P7-4）
 *
 * 零 API Key、零网络也能工作：音乐问答、白名单快捷指令、日常闲聊全部在本地
 * 用纯函数完成，因此可以用 node --test 100% 覆盖，不需要启动 Electron。
 *
 * 三条硬约束：
 * 1. 任何"执行动作"都必须返回白名单里的 action；调用方拿到的是数据，不是可执行
 *    字符串，运行时再二次校验（见 `sanitizeAction`）。
 * 2. 可选的 OpenAI 兼容模型只负责"闲聊语气"，指令解析永远先走本地，模型挂了
 *    就静默降级，绝不让用户看到报错。
 * 3. apiKey 只在内存与 safeStorage 密文里出现：本模块不打印、不回传、不写进
 *    Prompt 快照，`redactSecrets` 给日志与导出兜底。
 */

// ---------------------------------------------------------------- 动作白名单

const ACTIONS = Object.freeze({
  NONE: 'none',
  PLAY: 'play',
  PAUSE: 'pause',
  TOGGLE: 'toggle',
  NEXT: 'next',
  PREV: 'prev',
  LIKE: 'like',
  MUTE_TOGGLE: 'mute-toggle',
  VOLUME_UP: 'volume-up',
  VOLUME_DOWN: 'volume-down',
  VOLUME_SET: 'volume-set',
  FOCUS_START: 'focus-start',
  FOCUS_STOP: 'focus-stop',
  LYRICS_TOGGLE: 'lyrics-toggle',
  LYRICS_OPEN: 'lyrics-open',
  LYRICS_CLOSE: 'lyrics-close',
  LYRICS_LOCK: 'lyrics-lock',
  LYRICS_UNLOCK: 'lyrics-unlock',
  // Pack A · 生活化活动（桌宠姿态，不碰播放器状态）
  WOODEN_FISH: 'activity-wooden-fish',
  TYPING_WORK: 'activity-typing-work',
  SWEEPING_TIDY: 'activity-sweeping-tidy',
  CHARGING_SIP: 'activity-charging-sip',
  ACTIVITY_STOP: 'activity-stop',
  LIBRARY_TIDY: 'library-tidy',
});

const ACTION_LIST = Object.freeze(Object.values(ACTIONS));
const ACTION_WHITELIST = Object.freeze(new Set(ACTION_LIST));

/** 可以安全转交给播放器快捷键通道的动作（main.js 里 runPlayerCommand 的白名单子集）。 */
const PLAYER_ACTIONS = Object.freeze(
  new Set([ACTIONS.PLAY, ACTIONS.PAUSE, ACTIONS.TOGGLE, ACTIONS.NEXT, ACTIONS.PREV, ACTIONS.LIKE, ACTIONS.MUTE_TOGGLE, ACTIONS.VOLUME_UP, ACTIONS.VOLUME_DOWN])
);

/** 桌宠姿态类动作：由渲染层消费（pet:activity），播放器不认。 */
const PET_ACTIONS = Object.freeze(
  new Set([
    ACTIONS.WOODEN_FISH,
    ACTIONS.TYPING_WORK,
    ACTIONS.SWEEPING_TIDY,
    ACTIONS.CHARGING_SIP,
    ACTIONS.ACTIVITY_STOP,
    ACTIONS.LIBRARY_TIDY,
  ])
);

/** 短期对话历史：最近 8 轮（user + assistant 共 16 条消息）。 */
const HISTORY_LIMIT = 8;
const HISTORY_MESSAGE_MAX = 200;

const FOCUS_MINUTES = Object.freeze({ min: 1, max: 180, fallback: 25 });

// ---------------------------------------------------------------- 文本归一化

const FULLWIDTH = /[\uFF01-\uFF5E]/g;
const EMOJI_LIKE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu;

/** 输入归一化：全角转半角、去掉首尾空白与尾随标点，保留中文标点语义。 */
function normalizeInput(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw.normalize('NFKC').replace(FULLWIDTH, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > 200) text = text.slice(0, 200);
  return text;
}

function stripNoise(text) {
  return normalizeInput(text)
    .replace(/[，,。.！!？?、；;：:~～…]+$/g, '')
    .replace(EMOJI_LIKE, '')
    .trim();
}

function hasAny(text, patterns) {
  return patterns.some((re) => re.test(text));
}

// ---------------------------------------------------------------- 意图解析

const ACTION_RULES = Object.freeze([
  // 先处理焦点/歌词这类容易被「播放/暂停」误吞的复合句。
  {
    action: ACTIONS.FOCUS_STOP,
    re: /(?:停止|结束|退出|关掉|取消)(?:一下)?(?:专注|番茄|计时)/,
  },
  {
    action: ACTIONS.FOCUS_START,
    // 必须带"开始/来/开/进入"这类动词，或整句就是一个裸"专注"，
    // 否则「专注还剩多久」这类提问会被误判成开番茄钟。
    // 动词与"专注/番茄"之间允许夹一段时长（「来一个 25 分钟的番茄」）。
    re: /(?:开始|来|开|进入|搞)(?:一个|个|一场|一轮)?\s*(?:[\d一二三四五六七八九十两]{1,3}\s*(?:个)?\s*(?:小时|钟头|分钟)\s*的?\s*)?(?:专注|番茄|计时)|^(?:专注|番茄)(?:一下|一会|会儿|会|吧)?(?:\s*[\d一二三四五六七八九十两]{1,3}\s*(?:个)?\s*(?:小时|钟头|分钟))?$|(?:半(?:个)?\s*(?:小时|钟头)|[\d一二三四五六七八九十两]{1,3}\s*(?:分钟))\s*的?\s*(?:专注|番茄|计时)/,
  },
  {
    action: ACTIONS.LYRICS_LOCK,
    re: /(?:锁定|锁住|固定)(?:桌面)?歌词|歌词(?:窗)?(?:锁定|穿透|别挡)/,
  },
  {
    action: ACTIONS.LYRICS_UNLOCK,
    re: /(?:解锁|取消锁定|放开)(?:桌面)?歌词|歌词(?:窗)?(?:解锁|不穿透)/,
  },
  {
    action: ACTIONS.LYRICS_CLOSE,
    re: /(?:关闭|关掉|收起|隐藏|退出)(?:桌面)?歌词/,
  },
  {
    action: ACTIONS.LYRICS_OPEN,
    re: /(?:打开|开启|显示|亮出|弹出)(?:桌面)?歌词/,
  },
  {
    action: ACTIONS.LYRICS_TOGGLE,
    re: /(?:桌面)?歌词(?:窗)?(?:开关|切换|打开关闭)/,
  },
  {
    action: ACTIONS.ACTIVITY_STOP,
    // 活动收场：只在明确说"停/收/别敲了"时命中，绝不吞掉普通的"暂停"。
    re: /(?:停下|停下来|停一下活动|别(?:敲|扫|打)了|不(?:用|要)(?:敲|扫|打)了|结束(?:一?下)?活动|恢复待机|歇够了|不玩了|收起(?:道具|木鱼|扫帚|杯子))/,
  },
  {
    action: ACTIONS.WOODEN_FISH,
    re: /(?:敲|点|拍)(?:一?会儿|一?会|两下|几下)?(?:的)?木鱼|木鱼(?:敲|点|拍)(?:一?会儿|一?会|两下|几下)?/,
  },
  {
    action: ACTIONS.TYPING_WORK,
    re: /(?:假装|装作)(?:一下)?(?:在)?(?:工作|上班|写代码|敲代码)|(?:敲|写|打)(?:一?会儿|一?会)?(?:的)?(?:代码|键盘)|打字工作|对着笔记本|笔记本(?:打|敲)字/,
  },
  {
    action: ACTIONS.LIBRARY_TIDY,
    re: /整理(?:一?下|一?会儿)?(?:的)?(?:曲库|歌单|音乐库|收藏)|清理(?:一?下)?(?:曲库|歌单)|收拾(?:一?下)?(?:曲库|歌单)/,
  },
  {
    action: ACTIONS.SWEEPING_TIDY,
    re: /扫(?:地|一?下|一?会儿|房间|桌面|扫)|打扫|清扫|拿扫帚|(?:收拾|整理)(?:一?下)?(?:房间|桌面|桌子)/,
  },
  {
    action: ACTIONS.CHARGING_SIP,
    re: /喝(?:一?杯|一?口|点)?(?:茶|水|咖啡|热的)|捧(?:一?下)?(?:杯|个杯)|歇(?:一?会儿|一?会|一?下|会儿)|休息(?:一?下|一?会儿|会)|充(?:一?会儿)?电|慢充/,
  },
  {
    action: ACTIONS.VOLUME_UP,
    re: /(?:声音|音量)?(?:大|响)(?:一)?(?:点|些|声)|调大|增大|太小声|听不清/,
  },
  {
    action: ACTIONS.VOLUME_DOWN,
    re: /(?:声音|音量)?(?:小|轻)(?:一)?(?:点|些|声)|调小|减小|太吵|太响|吵死/,
  },
  {
    action: ACTIONS.MUTE_TOGGLE,
    re: /^(?:请)?(?:静音|别出声|安静|关掉?声音|闭麦)$|取消静音|解除静音/,
  },
  {
    action: ACTIONS.NEXT,
    re: /下一首|下一曲|下首歌|换一首|换首歌|切歌|跳过这首/,
  },
  {
    action: ACTIONS.PREV,
    re: /上一首|上一曲|上首歌|倒回|回到上/,
  },
  {
    action: ACTIONS.PAUSE,
    re: /^(?:请)?(?:暂停|停一下|先停|别放了|别唱了|停)$|暂停(?:一)?(?:下|会)|先暂停/,
  },
  {
    action: ACTIONS.PLAY,
    re: /^(?:请)?(?:播放|放歌|继续|继续播放|接着放|放吧)$|继续播放|接着放|播放吧/,
  },
  {
    action: ACTIONS.TOGGLE,
    re: /^(?:请)?(?:切换播放|播放暂停|播停)$/,
  },
]);

const QUESTION_RULES = Object.freeze([
  // Pack A：木鱼功德与"刚才说了什么"必须先于指令规则判定。
  { intent: 'wooden-fish-count', re: /敲了?(?:多少|几下|几次)(?:下|次|遍)?(?:的)?木鱼|木鱼.{0,8}(?:多少|几下|几次)|功德.{0,4}(?:多少|几)/ },
  { intent: 'recall', re: /(?:刚才|刚刚|上一条|上一句|前面).{0,4}(?:说|讲|问|聊)|你(?:刚才|刚刚)?说(?:的)?(?:啥|什么)|我说(?:的)?(?:啥|什么)/ },
  { intent: 'repeat', re: /再来(?:一次|一遍|一个)|再说(?:一遍|一次)|重复(?:一下|一遍)|again/i },
  { intent: 'now-playing', re: /(?:现在|正在).*(?:放|听)(?:的)?(?:什么|啥)|放(?:的)?(?:是)?(?:什么|哪首)|在放什么|当前(?:播放|歌曲)/ },
  { intent: 'focus-status', re: /专注(?:还)?(?:剩|剩多少|多久|多少时间)|(?:番茄|专注)(?:状态|进行到)/ },
  { intent: 'artist', re: /谁唱的|歌手(?:是)?谁|(?:这|那)(?:首|歌)(?:是)?(?:谁|谁唱)|这首歌的?(?:歌手|作者)/ },
  { intent: 'listen-total', re: /听了(?:多久|多长|多长时间)|听歌(?:时长|时间|多久)|今天听(?:了)?(?:多少|多久)/ },
  { intent: 'top-artist', re: /最常听(?:谁|的歌手|什么歌手)|最(?:喜欢|爱)听(?:谁|的)|听谁最多|我的(?:最爱|本命)/ },
  { intent: 'top-track', re: /最常听(?:的)?(?:歌|曲)|循环最多|单曲循环最多/ },
  { intent: 'relationship', re: /(?:我们|你和我|跟我).*(?:关系|熟|认识)|关系度|见面(?:了)?(?:多少|几天)/ },
]);

/** 抽出「25 分钟」「1 小时 10 分钟」「半小时」「四十分钟」这类时长。 */
function extractMinutes(text) {
  const source = typeof text === 'string' ? text : '';
  const hourMatch = /(\d{1,2})\s*(?:个)?\s*(?:小时|钟头)/.exec(source);
  const minuteMatch = /(\d{1,3})\s*(?:分钟|min)/i.exec(source);
  const chineseMinute = /([一二三四五六七八九十两]{1,3})\s*分钟/.exec(source);
  const halfHour = /半(?:个)?\s*(?:小时|钟头)/.test(source);

  let total = 0;
  let matched = false;
  if (hourMatch) {
    total += Number(hourMatch[1]) * 60;
    matched = true;
  }
  if (minuteMatch) {
    total += Number(minuteMatch[1]);
    matched = true;
  }
  if (!matched && chineseMinute) {
    total += chineseNumber(chineseMinute[1]);
    matched = true;
  }
  if (!matched && halfHour) {
    total = 30;
    matched = true;
  }
  if (!matched) return FOCUS_MINUTES.fallback;
  return clampMinutes(total);
}

function chineseNumber(raw) {
  const map = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  const text = String(raw || '');
  if (map[text] !== undefined) return map[text];
  if (text.length === 2) {
    if (text[0] === '十') return 10 + (map[text[1]] || 0);
    if (text[1] === '十') return (map[text[0]] || 0) * 10;
  }
  if (text.length === 3 && text[1] === '十') return (map[text[0]] || 0) * 10 + (map[text[2]] || 0);
  return FOCUS_MINUTES.fallback;
}

function clampMinutes(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return FOCUS_MINUTES.fallback;
  return Math.min(FOCUS_MINUTES.max, Math.max(FOCUS_MINUTES.min, Math.round(num)));
}

function extractPercent(text) {
  const match = /(\d{1,3})\s*(?:%|％|点|档)/.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, Math.round(value)));
}

/**
 * 解析一句话的意图。
 * @returns {{ kind: 'empty'|'action'|'question'|'chat', action: string, args: object, minutes: number, intent: string }}
 */
function parseIntent(raw) {
  const text = stripNoise(raw);
  const base = { kind: 'empty', action: ACTIONS.NONE, args: {}, minutes: 0, intent: '', text };
  if (!text) return base;

  // Pack A：木鱼功德 / 追问这类"问题"必须在指令规则之前拦下来，
  // 否则「敲了多少下木鱼」会被「敲木鱼」的动作规则吞掉。
  const QUESTION_FIRST = ['wooden-fish-count', 'recall', 'repeat'];
  for (const rule of QUESTION_RULES) {
    if (!QUESTION_FIRST.includes(rule.intent)) continue;
    if (!rule.re.test(text)) continue;
    return { ...base, kind: 'question', intent: rule.intent };
  }

  for (const rule of ACTION_RULES) {
    if (!rule.re.test(text)) continue;
    const args = {};
    if (rule.action === ACTIONS.FOCUS_START) {
      const minutes = extractMinutes(text);
      args.minutes = minutes;
      base.minutes = minutes;
    }
    if (rule.action === ACTIONS.VOLUME_SET) {
      const percent = extractPercent(text);
      args.volume = percent === null ? null : percent / 100;
    }
    return { ...base, kind: 'action', action: rule.action, args };
  }

  for (const rule of QUESTION_RULES) {
    if (!rule.re.test(text)) continue;
    return { ...base, kind: 'question', intent: rule.intent };
  }

  return { ...base, kind: 'chat' };
}

// ---------------------------------------------------------------- 上下文归一化

function asNumber(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function cleanLabel(value, max = 40) {
  if (value === undefined || value === null) return '';
  return String(value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** 把任意来源的上下文收敛成稳定结构，任何字段缺失都不会让回复炸掉。 */
function normalizeContext(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const player = input.player && typeof input.player === 'object' ? input.player : {};
  const focus = input.focus && typeof input.focus === 'object' ? input.focus : {};
  const memory = input.memory && typeof input.memory === 'object' ? input.memory : {};
  const settings = input.settings && typeof input.settings === 'object' ? input.settings : {};
  const topArtists = Array.isArray(memory.topArtists) ? memory.topArtists : [];
  const topTracks = Array.isArray(memory.topTracks) ? memory.topTracks : [];
  const now = asNumber(input.now, Date.now());
  const history = normalizeHistory(input.history);
  return {
    player: {
      title: cleanLabel(player.title),
      artist: cleanLabel(player.artist),
      playing: !!player.playing,
      hasTrack: !!player.hasTrack,
      muted: !!player.muted,
      volume: Math.min(1, Math.max(0, asNumber(player.volume, 0.85))),
    },
    focus: {
      phase: cleanLabel(focus.phase, 20),
      active: !!focus.active,
      remainingMs: Math.max(0, asNumber(focus.remainingMs)),
    },
    memory: {
      displayName: cleanLabel(memory.displayName, 16) || 'Lumi',
      tier: cleanLabel(memory.tier, 16),
      affinity: asNumber(memory.affinity),
      seenDays: Math.max(0, Math.round(asNumber(memory.seenDays))),
      totalListenMinutes: Math.max(0, Math.round(asNumber(memory.totalListenMinutes))),
      todayListenSec: Math.max(0, asNumber(memory.todayListenSec)),
      woodenFishCount: Math.max(0, Math.round(asNumber(memory.woodenFishCount))),
      topArtists: topArtists
        .filter((entry) => entry && typeof entry === 'object')
        .map((entry) => ({ name: cleanLabel(entry.name, 40), count: Math.max(0, Math.round(asNumber(entry.count))) }))
        .filter((entry) => entry.name)
        .slice(0, 5),
      topTracks: topTracks
        .filter((entry) => entry && typeof entry === 'object')
        .map((entry) => ({
          name: cleanLabel(entry.name, 40),
          artist: cleanLabel(entry.artist, 40),
          count: Math.max(0, Math.round(asNumber(entry.count))),
        }))
        .filter((entry) => entry.name)
        .slice(0, 5),
    },
    settings: {
      dnd: !!settings.dnd,
      voiceEnabled: !!settings.voiceEnabled,
    },
    now,
    hour: Number.isFinite(input.hour) ? Math.min(23, Math.max(0, Math.round(input.hour))) : new Date(now).getHours(),
    rng: typeof input.rng === 'function' ? input.rng : Math.random,
    // Pack A：最近 8 轮短期记忆。history 是拍平后的 role/content 消息，
    // lastReply / lastAction 供"刚才说啥""再来一次"这种本地追问使用。
    history,
    lastReply: lastReplyOf(input, history),
    lastAction: lastActionOf(input),
  };
}

/** 把 8 轮 round 对象或 role/content 消息拍平成稳定的 role/content 列表。 */
function normalizeHistory(raw) {
  const rounds = Array.isArray(raw) ? raw : [];
  const flat = [];
  for (const item of rounds) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.role === 'string' && typeof item.content === 'string') {
      const content = cleanLabel(item.content, HISTORY_MESSAGE_MAX);
      if (!content) continue;
      flat.push({ role: item.role === 'assistant' ? 'assistant' : 'user', content });
      continue;
    }
    const user = cleanLabel(item.user, HISTORY_MESSAGE_MAX);
    const assistant = cleanLabel(
      typeof item.reply === 'string' ? item.reply : typeof item.assistant === 'string' ? item.assistant : '',
      HISTORY_MESSAGE_MAX
    );
    if (user) flat.push({ role: 'user', content: user });
    if (assistant) flat.push({ role: 'assistant', content: assistant });
  }
  return flat.slice(-HISTORY_LIMIT * 2);
}

function lastReplyOf(input, history) {
  const explicit = cleanLabel(input.lastReply, HISTORY_MESSAGE_MAX);
  if (explicit) return explicit;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (history[i].role === 'assistant') return history[i].content;
  }
  return '';
}

function lastActionOf(input) {
  const rounds = Array.isArray(input.history) ? input.history : [];
  let action = '';
  for (let i = rounds.length - 1; i >= 0; i -= 1) {
    const item = rounds[i];
    if (!item || typeof item !== 'object') continue;
    if (typeof item.action === 'string' && item.action.trim()) {
      action = item.action.trim().toLowerCase();
      break;
    }
  }
  if (!action && typeof input.lastAction === 'string') action = input.lastAction.trim().toLowerCase();
  if (!ACTION_WHITELIST.has(action) || action === ACTIONS.NONE) return '';
  return action;
}

// ---------------------------------------------------------------- 回复

function formatMinutes(minutes) {
  const total = Math.max(0, Math.round(minutes));
  if (total < 60) return total + ' 分钟';
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest ? hours + ' 小时 ' + rest + ' 分钟' : hours + ' 小时';
}

function formatSeconds(seconds) {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return total + ' 秒';
  return formatMinutes(total / 60);
}

function pick(list, rng) {
  if (!Array.isArray(list) || !list.length) return '';
  const value = Number(rng());
  const index = Number.isFinite(value) ? Math.abs(Math.floor(value * list.length)) % list.length : 0;
  return list[index];
}

function timeBucket(hour) {
  const h = Math.min(23, Math.max(0, Math.round(asNumber(hour))));
  if (h < 5) return 'deep-night';
  if (h < 9) return 'morning';
  if (h < 12) return 'forenoon';
  if (h < 14) return 'noon';
  if (h < 18) return 'afternoon';
  if (h < 23) return 'evening';
  return 'late-night';
}

const GREETINGS = Object.freeze({
  'deep-night': ['这个点还醒着，我陪你听一会儿就睡吧。', '夜挺深了，音量我帮你压低一点？'],
  morning: ['早，今天想从哪首开始？', '早上好，先来点轻的醒醒神？'],
  forenoon: ['上午好，要不要放点有节奏的？', '我在，想听什么直接说。'],
  noon: ['中午了，放首慢的歇一下？', '午间档，来点不吵的？'],
  afternoon: ['下午容易犯困，我给你挑首提神的？', '阳光正好，放点亮的？'],
  evening: ['晚上了，今天听点什么？', '这个时间适合放点暖的。'],
  'late-night': ['夜深了，我把声音放柔一点。', '还醒着呀，陪你听最后一首？'],
});

const CHAT_LINES = Object.freeze({
  cold: [
    '我在听着呢，你想放什么？',
    '嗯，我记下了。要不要放首歌当背景？',
    '说慢点，我一直在。',
  ],
  warm: [
    '你说话的时候我面罩会亮一下，看见了吗？',
    '今天也一起听歌吧，我把音量留着。',
    '想到什么就说，我记性还行。',
  ],
  close: [
    '你一开口我就知道是你，老朋友了。',
    '不用客气，我们之间不用。',
    '你说，我听着，歌也一起听着。',
  ],
});

const ACK = Object.freeze({
  [ACTIONS.NEXT]: ['好，换下一首。', '下一首，走着。'],
  [ACTIONS.PREV]: ['回到上一首。', '倒回去了。'],
  [ACTIONS.PAUSE]: ['好，先停一下。', '暂停了，我安静会儿。'],
  [ACTIONS.PLAY]: ['继续，我听着。', '来了，接着放。'],
  [ACTIONS.TOGGLE]: ['切好了。', '换了个状态。'],
  [ACTIONS.MUTE_TOGGLE]: ['声音我关掉了。', '静音，收到。'],
  [ACTIONS.VOLUME_UP]: ['声音调大一点。', '好，响一点。'],
  [ACTIONS.VOLUME_DOWN]: ['声音小一点，别吵到你。', '好，压低了。'],
  [ACTIONS.LYRICS_OPEN]: ['桌面歌词打开了，往下看。', '歌词窗亮出来了。'],
  [ACTIONS.LYRICS_CLOSE]: ['歌词收起来了。', '桌面歌词关掉了。'],
  [ACTIONS.LYRICS_TOGGLE]: ['歌词窗切了一下。', '好了，歌词跟着你的设置走。'],
  [ACTIONS.LYRICS_LOCK]: ['锁定了，现在不挡你操作。', '开到穿透，随便点。'],
  [ACTIONS.LYRICS_UNLOCK]: ['解锁了，可以拖动定位。', '锁解开了，拖着放吧。'],
  [ACTIONS.FOCUS_STOP]: ['这轮专注结束了，起来走两步。', '好，专注收工。'],
  [ACTIONS.WOODEN_FISH]: ['好，木鱼给你敲起来。', '静一静，敲会儿木鱼。'],
  [ACTIONS.TYPING_WORK]: ['行，我假装在敲代码。', '笔记本亮了，别笑我。'],
  [ACTIONS.SWEEPING_TIDY]: ['扫帚拿出来，扫两下。', '好，桌面我收拾一下。'],
  [ACTIONS.CHARGING_SIP]: ['那就慢下来，我捧杯热的。', '歇会儿，充点电。'],
  [ACTIONS.ACTIVITY_STOP]: ['好，收摊。', '不动了，回待机。'],
  [ACTIONS.LIBRARY_TIDY]: ['曲库我来理一遍。', '好，顺手把歌单摞整齐。'],
});

function localChatReply(context, text) {
  const tier = context.memory.tier;
  const bucket = timeBucket(context.hour);
  const pool = tier === 'close' ? CHAT_LINES.close : tier === 'warm' ? CHAT_LINES.warm : CHAT_LINES.cold;
  if (text.length <= 2) return pick(GREETINGS[bucket], context.rng);
  if (/你好|嗨|在吗|hello|hi/i.test(text)) return pick(GREETINGS[bucket], context.rng);
  if (/谢谢|辛苦|厉害/.test(text)) return pick(['不客气，应该的。', '举手之劳，歌继续放着？'], context.rng);
  if (/累|困|烦|难过|emo/i.test(text)) {
    return pick(
      bucket === 'deep-night' || bucket === 'late-night'
        ? ['那就别硬撑，我放首慢的，早点睡。', '累了就靠一会儿，我把音量收着。']
        : ['先深呼吸，我给你放点松的。', '累了就停一下，音乐我来看着。'],
      context.rng
    );
  }
  if (/开心|高兴|太好了/.test(text)) return pick(['那正好，来首更开心的。', '看你高兴我也亮起来了。'], context.rng);
  return pick(pool, context.rng);
}

function focusReply(context) {
  const minutes = Math.round(context.focus.remainingMs / 60000);
  if (!context.focus.active) return ['现在没有在专注，要开一个吗？', '专注是空的，说个分钟数我就开始。'];
  return ['还差 ' + Math.max(1, minutes) + ' 分钟，我安静陪着。', '专注还剩 ' + Math.max(1, minutes) + ' 分钟，我不吵你。'];
}

/**
 * 生成一句回复 + 受控动作。
 * @returns {{ reply: string, mood: string, action: string, args: object, kind: string }}
 */
function composeReply(intent, rawContext) {
  const context = normalizeContext(rawContext);
  const parsed = intent && typeof intent === 'object' ? intent : parseIntent(intent);
  const reply = (text, mood = 'idle') => ({ reply: text, mood, action: parsed.action || ACTIONS.NONE, args: parsed.args || {}, kind: parsed.kind });

  if (parsed.kind === 'empty') {
    return reply('嗯？我没听清，再说一遍？', 'idle');
  }

  if (parsed.kind === 'action') {
    if (parsed.action === ACTIONS.FOCUS_START) {
      const minutes = clampMinutes(parsed.args.minutes);
      return {
        reply: '好，' + minutes + ' 分钟专注开始，我把搭话收起来。',
        mood: 'focus',
        action: ACTIONS.FOCUS_START,
        args: { minutes },
        kind: 'action',
      };
    }
    if (parsed.action === ACTIONS.FOCUS_STOP) {
      return { reply: pick(ACK[ACTIONS.FOCUS_STOP], context.rng), mood: 'happy', action: ACTIONS.FOCUS_STOP, args: {}, kind: 'action' };
    }
    if (parsed.action === ACTIONS.VOLUME_UP || parsed.action === ACTIONS.VOLUME_DOWN) {
      const delta = parsed.action === ACTIONS.VOLUME_UP ? 0.05 : -0.05;
      const volume = Math.min(1, Math.max(0, Number((context.player.volume + delta).toFixed(2))));
      return {
        reply: pick(ACK[parsed.action], context.rng) + '（' + Math.round(volume * 100) + '%）',
        mood: 'happy',
        action: parsed.action,
        args: { delta, volume },
        kind: 'action',
      };
    }
    const ackPool = ACK[parsed.action];
    return {
      reply: ackPool ? pick(ackPool, context.rng) : '好。',
      mood:
        parsed.action === ACTIONS.NEXT || parsed.action === ACTIONS.PREV || PET_ACTIONS.has(parsed.action)
          ? 'happy'
          : 'idle',
      action: parsed.action,
      args: parsed.args || {},
      kind: 'action',
    };
  }

  if (parsed.kind === 'question') {
    const { player, memory } = context;
    // Pack A：木鱼功德与"刚才说啥 / 再来一次"这类短记忆追问。
    if (parsed.intent === 'wooden-fish-count') {
      const count = memory.woodenFishCount;
      if (!count) return reply('还没敲过。想静一静就说「敲会儿木鱼」。', 'idle');
      return reply('到这会儿敲了 ' + count + ' 下，功德 +' + count + '。', 'happy');
    }
    if (parsed.intent === 'recall') {
      if (!context.lastReply) return reply('刚才还没说什么呢。', 'idle');
      return reply('我刚才说的是「' + context.lastReply.replace(/[。！？；]+$/, '') + '」', 'idle');
    }
    if (parsed.intent === 'repeat') {
      const action = context.lastAction;
      if (action && action !== ACTIONS.ACTIVITY_STOP) {
        return {
          reply: '好，再来一次。',
          mood: PET_ACTIONS.has(action) ? 'happy' : 'idle',
          action,
          args: {},
          kind: 'action',
        };
      }
      if (context.lastReply) return reply('再说一遍：' + context.lastReply, 'idle');
      return reply('刚才没做什么，要不放首歌？', 'idle');
    }
    if (parsed.intent === 'now-playing') {
      if (!player.hasTrack) {
        return reply(
          context.focus.active ? '现在没放歌，专注还在走。' : '现在还没放歌，挑一首？',
          'idle'
        );
      }
      const state = player.playing ? '正在放' : '暂停在';
      return reply(state + '《' + player.title + '》' + (player.artist ? '，' + player.artist : '') + '。', 'happy');
    }
    if (parsed.intent === 'artist') {
      if (!player.hasTrack) return reply('还没有歌在放，先挑一首？', 'idle');
      return reply(
        player.artist ? '这首是 ' + player.artist + ' 的《' + player.title + '》。' : '这首《' + player.title + '》没写歌手名。',
        'happy'
      );
    }
    if (parsed.intent === 'listen-total') {
      if (memory.todayListenSec >= 60) {
        return reply('今天你听了 ' + formatSeconds(memory.todayListenSec) + '，我一直在旁边。', 'happy');
      }
      if (memory.totalListenMinutes > 0) {
        return reply('今天还没怎么听；到目前我们一共听了 ' + formatMinutes(memory.totalListenMinutes) + '。', 'idle');
      }
      return reply('今天还没开始听呢，现在放一首？', 'idle');
    }
    if (parsed.intent === 'top-artist') {
      const top = memory.topArtists[0];
      if (!top) return reply('还没攒够记录，多听几首我就能告诉你。', 'idle');
      const second = memory.topArtists[1];
      return reply(
        '你听得最多的是 ' + top.name + '（' + top.count + ' 次）' + (second ? '，' + second.name + '追得挺紧。' : '。'),
        'happy'
      );
    }
    if (parsed.intent === 'top-track') {
      const top = memory.topTracks[0];
      if (!top) return reply('还没有循环记录，先听几首？', 'idle');
      return reply('循环最多的是《' + top.name + '》' + (top.artist ? '·' + top.artist : '') + '（' + top.count + ' 次）。', 'happy');
    }
    if (parsed.intent === 'relationship') {
      const days = memory.seenDays || 1;
      return reply(
        '我们已经一起 ' + days + ' 天了，关系度 ' + memory.affinity + '（' + (memory.tier || '初见') + '）。',
        'happy'
      );
    }
    return reply(pick(focusReply(context), context.rng), context.focus.active ? 'focus' : 'idle');
  }

  return reply(localChatReply(context, parsed.text), 'idle');
}

/** 一步到位：解析 + 回复，本地专用。 */
function ask(rawText, rawContext) {
  const intent = parseIntent(rawText);
  const composed = composeReply(intent, rawContext);
  return { ...composed, intent, source: 'local' };
}

// ---------------------------------------------------------------- 动作二次校验

/**
 * 运行时白名单校验：任何来源（本地、模型、IPC）的动作都要先过这一关。
 * @returns {{ action: string, args: object }}
 */
function sanitizeAction(action, args) {
  const name = typeof action === 'string' ? action.trim().toLowerCase() : '';
  if (!ACTION_WHITELIST.has(name) || name === ACTIONS.NONE) return { action: ACTIONS.NONE, args: {} };
  const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const out = { action: name, args: {} };
  if (name === ACTIONS.FOCUS_START) out.args.minutes = clampMinutes(input.minutes);
  if (name === ACTIONS.VOLUME_UP) out.args.delta = 0.05;
  if (name === ACTIONS.VOLUME_DOWN) out.args.delta = -0.05;
  if (name === ACTIONS.VOLUME_SET) {
    const volume = Number(input.volume);
    out.args.volume = Number.isFinite(volume) ? Math.min(1, Math.max(0, Number(volume.toFixed(2)))) : 0.85;
  }
  return out;
}

// ---------------------------------------------------------------- 语音计划

const VOICE_REASONS = Object.freeze({
  OK: 'ok',
  DISABLED: 'disabled',
  EMPTY: 'empty',
  NO_VOICE: 'no-voice',
  DND: 'dnd',
  FOCUS: 'focus',
  LATE_NIGHT: 'late-night',
  REDUCED: 'reduced-motion',
});

/** 深夜免打扰窗口：23:00–05:59。 */
function isQuietHour(hour) {
  const h = Math.min(23, Math.max(0, Math.round(asNumber(hour))));
  return h >= 23 || h < 6;
}

/**
 * 朗读干净化：去 Markdown / 引号 / 表情，保留中文标点，截断到一句。
 */
function sanitizeSpeakText(raw, maxChars = 60) {
  let text = typeof raw === 'string' ? raw : '';
  text = text.replace(/```[\s\S]*?```/g, ' ');
  text = text.replace(/[*_`#>~]/g, '');
  text = text.replace(EMOJI_LIKE, '');
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.round(maxChars) : 60;
  if (text.length <= limit) return text;
  const clipped = text.slice(0, limit);
  const stopAt = Math.max(clipped.lastIndexOf('。'), clipped.lastIndexOf('！'), clipped.lastIndexOf('？'), clipped.lastIndexOf('；'));
  return stopAt >= 8 ? clipped.slice(0, stopAt + 1) : clipped.replace(/[，,、；;：:]$/, '') + '…';
}

/**
 * 语音是否该朗读：默认关闭；免打扰 / 专注 / 深夜 / 无可用语音一律静默。
 * @returns {{ speak: boolean, reason: string, text: string }}
 */
function resolveVoicePlan(input = {}) {
  const config = input && typeof input === 'object' ? input : {};
  const text = sanitizeSpeakText(config.text, config.maxChars);
  const hour = Number.isFinite(config.hour) ? config.hour : new Date(asNumber(config.now, Date.now())).getHours();
  if (!config.enabled) return { speak: false, reason: VOICE_REASONS.DISABLED, text };
  if (!text) return { speak: false, reason: VOICE_REASONS.EMPTY, text };
  if (config.reducedMotion) return { speak: false, reason: VOICE_REASONS.REDUCED, text };
  if (config.hasVoice === false) return { speak: false, reason: VOICE_REASONS.NO_VOICE, text };
  if (config.dnd) return { speak: false, reason: VOICE_REASONS.DND, text };
  if (config.focusing) return { speak: false, reason: VOICE_REASONS.FOCUS, text };
  if (isQuietHour(hour) && !config.allowLateNight) return { speak: false, reason: VOICE_REASONS.LATE_NIGHT, text };
  return { speak: true, reason: VOICE_REASONS.OK, text };
}

/** 语音参数：优先中文、语速柔和，方便渲染进程直接丢给 speechSynthesis。 */
function voiceUtteranceOptions(input = {}) {
  const config = input && typeof input === 'object' ? input : {};
  const rate = Number.isFinite(config.rate) ? Math.min(2, Math.max(0.5, config.rate)) : 0.92;
  return { lang: 'zh-CN', rate, pitch: 1.06, volume: 0.9 };
}

// ---------------------------------------------------------------- 听歌计时器

/**
 * 极简今日听歌计时：主进程在 player:state 变化时喂 playing 状态即可。
 * 跨天自动归零，避免「今天听了多久」答成累计值。
 */
function createListenMeter(options = {}) {
  const config = options && typeof options === 'object' ? options : {};
  const clock = typeof config.now === 'function' ? config.now : () => Date.now();
  const nowFn = () => (Number.isFinite(config.startAt) ? config.startAt : Number(clock()) || 0);

  let dayKey = '';
  let totalMs = 0;
  let playingSince = 0;
  let lastAt = nowFn();

  function dayOf(time) {
    const date = new Date(time);
    return date.getFullYear() + '-' + (date.getMonth() + 1) + '-' + date.getDate();
  }

  function startOfDay(time) {
    const date = new Date(time);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  }

  function rollOver(time) {
    const key = dayOf(time);
    if (key === dayKey) return;
    dayKey = key;
    totalMs = 0;
    // 跨天时把"播放中"的起点夹到当天 0 点，避免把昨天的时长算进今天。
    if (playingSince && playingSince < startOfDay(time)) playingSince = startOfDay(time);
  }

  function tick(playing, atMs) {
    const at = Number.isFinite(atMs) ? atMs : nowFn();
    rollOver(at);
    // 只要存在"播放中的开区间"就先结算，再决定是否继续开新区间；
    // 这样停下来的那一刻也能把最后一段时长算进去。
    if (playingSince) totalMs += Math.max(0, at - playingSince);
    playingSince = playing ? at : 0;
    lastAt = at;
    return totalMs;
  }

  function todaySec(atMs) {
    const at = Number.isFinite(atMs) ? atMs : nowFn();
    rollOver(at);
    const live = playingSince ? Math.max(0, at - playingSince) : 0;
    return Math.round((totalMs + live) / 1000);
  }

  rollOver(lastAt);
  return {
    tick,
    todaySec,
    reset() {
      totalMs = 0;
      playingSince = 0;
      dayKey = '';
    },
    snapshot() {
      return { dayKey, playing: !!playingSince, todaySec: todaySec() };
    },
  };
}

// ---------------------------------------------------------------- 可选模型路由

const MODEL_DEFAULTS = Object.freeze({
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  timeoutMs: 9000,
  temperature: 0.7,
  maxTokens: 160,
});

const MODEL_REASONS = Object.freeze({
  OK: 'ok',
  DISABLED: 'disabled',
  UNCONFIGURED: 'unconfigured',
  BAD_URL: 'bad-url',
  TIMEOUT: 'timeout',
  NETWORK: 'network',
  HTTP: 'http',
  PARSE: 'parse',
  EMPTY: 'empty',
});

/** 只接受 http/https，且必须带主机名；脏配置直接判非法而不是抛错。 */
function validateBaseUrl(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return '';
  let url;
  try {
    url = new URL(text);
  } catch {
    return '';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
  if (!url.hostname) return '';
  return text.replace(/\/+$/, '');
}

/** baseUrl + model 拼出 OpenAI 兼容的 chat/completions 地址。 */
function buildChatUrl(baseUrl) {
  const base = validateBaseUrl(baseUrl);
  if (!base) return '';
  if (/\/chat\/completions$/i.test(base)) return base;
  if (/\/v\d+$/i.test(base)) return base + '/chat/completions';
  return base + '/v1/chat/completions';
}

function buildChatRequest(input = {}) {
  const config = input && typeof input === 'object' ? input : {};
  const url = buildChatUrl(config.baseUrl);
  const messages = Array.isArray(config.messages)
    ? config.messages
        .filter((item) => item && typeof item === 'object')
        .map((item) => ({ role: String(item.role || 'user'), content: String(item.content || '').slice(0, 2000) }))
        .filter((item) => item.content)
    : [];
  return {
    url,
    body: {
      model: cleanLabel(config.model, 80) || MODEL_DEFAULTS.model,
      messages,
      temperature: Number.isFinite(config.temperature) ? config.temperature : MODEL_DEFAULTS.temperature,
      max_tokens: Number.isFinite(config.maxTokens) ? Math.round(config.maxTokens) : MODEL_DEFAULTS.maxTokens,
      stream: false,
    },
  };
}

/** 从 chat/completions 响应里抽出第一段文本；结构不对返回空串。 */
function parseChatResponse(json) {
  if (!json || typeof json !== 'object') return '';
  const choices = Array.isArray(json.choices) ? json.choices : [];
  for (const choice of choices) {
    const message = choice && choice.message ? choice.message : choice && choice.delta ? choice.delta : null;
    const content = message && typeof message.content === 'string' ? message.content : '';
    if (content.trim()) return content.trim();
  }
  return '';
}

/** 日志 / 导出兜底：把已知密钥从字符串里抹掉。 */
function redactSecrets(value, secrets) {
  let out = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
  const list = Array.isArray(secrets) ? secrets : secrets ? [secrets] : [];
  for (const secret of list) {
    const key = typeof secret === 'string' ? secret.trim() : '';
    if (key.length < 4) continue;
    out = out.split(key).join('***');
  }
  return out;
}

/**
 * 可选的 OpenAI 兼容模型路由（默认关闭）。
 * 任何异常都转换成 { ok:false, reason }，调用方据此无缝降级到本地大脑。
 */
function createModelRouter(options = {}) {
  const config = options && typeof options === 'object' ? options : {};
  const fetchImpl = typeof config.fetchImpl === 'function' ? config.fetchImpl : null;
  const logger = config.logger && typeof config.logger === 'object' ? config.logger : null;
  const timeoutMs = Number.isFinite(config.timeoutMs) ? Math.max(500, config.timeoutMs) : MODEL_DEFAULTS.timeoutMs;

  function settings(raw) {
    const input = raw && typeof raw === 'object' ? raw : {};
    return {
      enabled: !!input.enabled,
      baseUrl: validateBaseUrl(input.baseUrl),
      model: cleanLabel(input.model, 80) || MODEL_DEFAULTS.model,
      apiKey: typeof input.apiKey === 'string' ? input.apiKey.trim() : '',
    };
  }

  function describe(raw) {
    const cfg = settings(raw);
    return {
      enabled: cfg.enabled,
      configured: !!(cfg.baseUrl && cfg.apiKey),
      baseUrl: cfg.baseUrl,
      // 这里返回"用户真正填了什么"，没填就是空串：设置页据此显示占位符而不是假装已配置。
      model: typeof raw === 'object' && raw && typeof raw.model === 'string' ? cleanLabel(raw.model, 80) : '',
      defaultModel: MODEL_DEFAULTS.model,
      hasApiKey: !!cfg.apiKey,
    };
  }

  async function complete(raw, request = {}) {
    const cfg = settings(raw);
    if (!cfg.enabled) return { ok: false, reason: MODEL_REASONS.DISABLED, text: '' };
    // 完全没填 = 未配置；填了但地址非法 = 坏地址。两种都直接降级，不浪费一次请求。
    if (!cfg.baseUrl && !cfg.apiKey) return { ok: false, reason: MODEL_REASONS.UNCONFIGURED, text: '' };
    if (!cfg.baseUrl) return { ok: false, reason: MODEL_REASONS.BAD_URL, text: '' };
    if (!cfg.apiKey) return { ok: false, reason: MODEL_REASONS.UNCONFIGURED, text: '' };
    if (!fetchImpl) return { ok: false, reason: MODEL_REASONS.NETWORK, text: '' };

    const { url, body } = buildChatRequest({
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      messages: request.messages,
      temperature: request.temperature,
      maxTokens: request.maxTokens,
    });
    if (!url) return { ok: false, reason: MODEL_REASONS.BAD_URL, text: '' };

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : 0;
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + cfg.apiKey,
        },
        body: JSON.stringify(body),
        signal: controller ? controller.signal : undefined,
      });
      if (!response || (response.ok === false)) {
        return { ok: false, reason: MODEL_REASONS.HTTP, status: response ? response.status : 0, text: '' };
      }
      const json = typeof response.json === 'function' ? await response.json() : null;
      const text = parseChatResponse(json);
      if (!text) return { ok: false, reason: MODEL_REASONS.PARSE, text: '' };
      return { ok: true, reason: MODEL_REASONS.OK, text, status: response.status || 200 };
    } catch (err) {
      const name = err && err.name ? String(err.name) : '';
      const reason = name === 'AbortError' ? MODEL_REASONS.TIMEOUT : MODEL_REASONS.NETWORK;
      if (logger && typeof logger.warn === 'function') {
        // 只记录归类原因，绝不打印请求头 / apiKey / Prompt 原文。
        logger.warn('[companion] model route failed:', reason);
      }
      return { ok: false, reason, text: '' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return { describe, complete };
}

/** 给模型的路由 Prompt：只带最少上下文，且不含任何密钥。 */
function buildModelMessages(input = {}) {
  const config = input && typeof input === 'object' ? input : {};
  const context = normalizeContext(config.context);
  const player = context.player;
  const system = [
    '你是桌面机器人伙伴 Lumi，说话短、口语化、不客服腔，用中文，一次最多两句。',
    '你只能聊天，不要编造可以执行的操作；播放/音量/专注由本地指令负责。',
    '你了解的情况：' + (player.hasTrack ? '正在播放《' + player.title + '》' + (player.artist ? '，' + player.artist : '') : '当前没有播放歌曲') + '；',
    '关系度 ' + context.memory.affinity + '（' + (context.memory.tier || '初见') + '），一起 ' + (context.memory.seenDays || 1) + ' 天；',
    context.memory.woodenFishCount > 0 ? '你敲过 ' + context.memory.woodenFishCount + ' 下木鱼；' : '',
    '现在是 ' + context.hour + ' 点。',
  ].join('');
  // Pack A：最近 8 轮（16 条消息）短期记忆一起送进上下文，绝不带任何密钥。
  const history = normalizeHistory(config.history)
    .slice(-HISTORY_LIMIT * 2)
    .map((item) => ({ role: item.role, content: item.content.slice(0, HISTORY_MESSAGE_MAX) }));
  return [
    { role: 'system', content: system },
    ...history,
    { role: 'user', content: normalizeInput(config.text).slice(0, 200) },
  ];
}

/**
 * 闲聊总入口：指令永远本地处理；只有纯闲聊才尝试模型，失败无缝降级。
 * 返回结构固定 { reply, mood, action, args, source, reason }。
 */
async function converse(rawText, rawContext, options = {}) {
  const config = options && typeof options === 'object' ? options : {};
  const local = ask(rawText, rawContext);
  const localResult = {
    reply: local.reply,
    mood: local.mood,
    action: local.action,
    args: local.args,
    source: 'local',
    reason: 'local',
  };
  // 指令与问答完全本地，既快又不会因为网络挂掉而变化。
  if (local.kind === 'action' || local.kind === 'question' || local.kind === 'empty') return localResult;
  if (!config.router || typeof config.router.complete !== 'function') return localResult;

  const result = await (async () => {
    try {
      return await config.router.complete(config.modelConfig, {
        messages: buildModelMessages({ context: rawContext, text: rawText, history: config.history }),
        maxTokens: 140,
        temperature: 0.8,
      });
    } catch {
      // 模型路由自己抛错（第三方实现 / 网络库异常）时同样静默降级。
      return { ok: false, reason: MODEL_REASONS.NETWORK, text: '' };
    }
  })();
  if (!result || !result.ok || !result.text) {
    return { ...localResult, reason: (result && result.reason) || 'unavailable' };
  }
  return {
    reply: sanitizeSpeakText(result.text, 80),
    mood: 'happy',
    action: ACTIONS.NONE,
    args: {},
    source: 'model',
    reason: 'ok',
  };
}

// ---------------------------------------------------------------- 短期对话历史

/**
 * 有界短期对话记忆：只留最近 8 轮。
 * 既给本地追问（"刚才说啥" / "再来一次"）用，也可以直接把 `context()` 喂给
 * normalizeContext / buildModelMessages，模型就能看到最近几轮，而不是孤零零一句。
 *
 * @param {{limit?: number}} [options]
 * @returns {{limit:number, push:Function, list:Function, latest:Function, messages:Function, context:Function, clear:Function, size:Function}}
 */
function createConversationHistory(options) {
  const config = options && typeof options === 'object' ? options : {};
  const limit = Math.min(32, Math.max(1, Math.round(asNumber(config.limit, HISTORY_LIMIT))));
  let rounds = [];

  function normalizeRound(input) {
    const item = input && typeof input === 'object' ? input : {};
    const user = cleanLabel(item.user === undefined ? item.text : item.user, HISTORY_MESSAGE_MAX);
    const reply = cleanLabel(item.reply === undefined ? item.assistant : item.reply, HISTORY_MESSAGE_MAX);
    if (!user && !reply) return null;
    const rawAction = typeof item.action === 'string' ? item.action.trim().toLowerCase() : '';
    return {
      user,
      reply,
      action: ACTION_WHITELIST.has(rawAction) ? rawAction : ACTIONS.NONE,
      args: item.args && typeof item.args === 'object' && !Array.isArray(item.args) ? { ...item.args } : {},
      at: asNumber(item.at, Date.now()),
    };
  }

  function clone(list) {
    return list.map((round) => ({ ...round, args: { ...round.args } }));
  }

  function push(input) {
    const round = normalizeRound(input);
    if (!round) return list();
    rounds.push(round);
    if (rounds.length > limit) rounds = rounds.slice(rounds.length - limit);
    return list();
  }

  function list() {
    return clone(rounds);
  }

  function latest(count) {
    const n = Math.max(1, Math.round(asNumber(count, 1)));
    return clone(rounds.slice(-n));
  }

  function messages(count) {
    const n = Math.max(1, Math.round(asNumber(count, limit)));
    const flat = [];
    for (const round of rounds.slice(-n)) {
      if (round.user) flat.push({ role: 'user', content: round.user });
      if (round.reply) flat.push({ role: 'assistant', content: round.reply });
    }
    return flat;
  }

  /** 直接摊进 ask / converse / buildModelMessages 的上下文。 */
  function context() {
    const recent = rounds[rounds.length - 1];
    return {
      history: list(),
      lastReply: recent && recent.reply ? recent.reply : '',
      lastAction: recent && recent.action && recent.action !== ACTIONS.NONE ? recent.action : '',
    };
  }

  function clear() {
    rounds = [];
    return [];
  }

  return {
    limit,
    push,
    list,
    latest,
    messages,
    context,
    clear,
    size: () => rounds.length,
  };
}

// ---------------------------------------------------------------- 导出

module.exports = {
  ACTIONS,
  ACTION_LIST,
  ACTION_WHITELIST,
  PLAYER_ACTIONS,
  PET_ACTIONS,
  HISTORY_LIMIT,
  FOCUS_MINUTES,
  VOICE_REASONS,
  MODEL_DEFAULTS,
  MODEL_REASONS,
  normalizeInput,
  parseIntent,
  normalizeContext,
  composeReply,
  ask,
  createConversationHistory,
  sanitizeAction,
  sanitizeSpeakText,
  isQuietHour,
  resolveVoicePlan,
  voiceUtteranceOptions,
  createListenMeter,
  validateBaseUrl,
  buildChatUrl,
  buildChatRequest,
  parseChatResponse,
  redactSecrets,
  createModelRouter,
  buildModelMessages,
  converse,
  formatMinutes,
  formatSeconds,
  timeBucket,
};