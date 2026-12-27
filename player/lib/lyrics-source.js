'use strict';

/**
 * LumiMusic · 自动歌词来源内核（纯 Node，零新依赖）
 *
 * 统一「本地没有 .lrc 时」的普通联网取词链路所需的纯逻辑：
 *   1. 联网主源 LRCLIB（优先 syncedLyrics，缺失时用 plainLyrics 合成时间轴）；
 *   2. 联网备源 lyrics.ovh（纯文本，同样合成时间轴）；
 *   3. 未命中时不再调用大模型生成歌词。
 *
 * 这里刻意不 require('electron')，fetch 通过参数注入，因此可以直接
 * `node --test` 覆盖：mock 一个 fetch 就能验证命中 / 兜底 / 超时 / 相似度校验。
 * 磁盘缓存也只依赖 node:fs，供主进程以 userData/lyrics-cache.json 复用。
 */

const fs = require('node:fs');
const path = require('node:path');

// 与需求约定一致：公开接口显式标识自己，单源 6s 超时，缓存上限 500 条。
const USER_AGENT = 'LumiMusic/2.0';
const SOURCE_TIMEOUT_MS = 6000;
const CACHE_MAX_ENTRIES = 500;
const LRCLIB_ENDPOINT = 'https://lrclib.net/api/get';
const LYRICS_OVH_ENDPOINT = 'https://api.lyrics.ovh/v1';
const SOURCES = Object.freeze(['lrclib', 'lyricsovh']);

// 纯文本歌词里常见的元信息行：作词 / 作曲 / 编曲 / 制作人 / 版权声明等。
// 这些行没有演唱时间，硬塞进时间轴会让滚动歌词出现莫名其妙的“念白”。
const METADATA_LINE_RE = new RegExp(
  '^(' +
    [
      '作词', '作曲', '编曲', '制作人', '监制', '出品人', '出品', '发行', '版权',
      '词', '曲', '演唱', '原唱', '翻唱', '混音', '母带', '录音', '和声', '配唱',
      '吉他', '贝斯', '鼓', '键盘', '弦乐', '钢琴', '合成器', '录音室', '录音棚',
      '企划', '统筹', '宣传', 'OP', 'SP',
      'Lyrics', 'Composer', 'Arranger', 'Producer', 'Written by', 'Mixed by', 'Mastered by',
    ].join('|') +
    ')\\s*[:：/]?',
  'i'
);
// 版权声明 / 纯音乐提示整行丢弃（没有固定前缀，单独匹配）。
const COPYRIGHT_LINE_RE = /(未经许可|不得翻唱|版权所有|copyright|all rights reserved|纯音乐|请欣赏|instrumental)/i;
// 已经是 LRC 时间戳的行，合成时先剥掉旧时间戳，避免叠加。
const LRC_STAMP_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

// ---------------------------------------------------------------- 文本归一化

/**
 * 歌名 / 歌手归一化，用于相似度匹配：
 * 统一 NFKC、忽略大小写与标点、去掉音频扩展名、括号版本标记
 * （(Live) / [Remastered 2011] / 【伴奏】）与 feat. / ft. 合作歌手。
 * 注意：只做「比对用」归一化，不改变展示文本。
 */
function normalizeForMatch(value) {
  let text = String(value == null ? '' : value);
  if (typeof text.normalize === 'function') text = text.normalize('NFKC');
  text = text.toLowerCase();
  text = text.replace(/\.(mp3|m4a|aac|flac|wav|ogg|oga|opus|wma|aiff?)\s*$/i, ' ');
  // 括号内通常是版本标记或影视说明；嵌套括号由多轮替换处理。
  for (let i = 0; i < 4; i += 1) {
    const next = text.replace(/[(（[【][^)）\]】]*[)）\]】]/g, ' ');
    if (next === text) break;
    text = next;
  }
  // feat. / featuring / ft. 后面的合作歌手不参与主歌名比对。
  text = text.replace(/\b(?:feat|featuring|ft)\b\.?\s*[^,;|/]*/gi, ' ');
  // 常见的 "- Remastered 2011" / "- Live" / "现场版" 尾注。
  text = text.replace(
    /\s*-\s*(?:remaster(?:ed)?|live|acoustic|mono|stereo|radio\s*edit|demo|edit|instrumental|karaoke|cover)\b[\s\S]*$/i,
    ' '
  );
  text = text.replace(/\s*(?:现场版|伴奏版|翻唱版|纯音乐版|重制版|完整版|电视剧|片尾曲|主题曲)[\s\S]*$/i, ' ');
  // 标点 / 符号 / 空白一律忽略，中文场景下比逐字编辑距离更稳。
  return text.replace(/[\p{P}\p{S}\s]+/gu, '');
}

/** 归一化后的编辑距离相似度（1 = 完全一致，0 = 完全无关）。 */
function similarity(left, right) {
  const a = normalizeForMatch(left);
  const b = normalizeForMatch(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const long = a.length >= b.length ? a : b;
  const short = a.length >= b.length ? b : a;
  const prev = new Array(short.length + 1);
  const curr = new Array(short.length + 1);
  for (let j = 0; j <= short.length; j += 1) prev[j] = j;
  for (let i = 1; i <= long.length; i += 1) {
    curr[0] = i;
    const code = long.charCodeAt(i - 1);
    for (let j = 1; j <= short.length; j += 1) {
      const cost = code === short.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= short.length; j += 1) prev[j] = curr[j];
  }
  return 1 - prev[short.length] / long.length;
}

function candidateTitle(candidate) {
  const c = candidate && typeof candidate === 'object' ? candidate : {};
  return c.trackName || c.title || c.name || '';
}

function candidateArtist(candidate) {
  const c = candidate && typeof candidate === 'object' ? candidate : {};
  return c.artistName || c.artist || c.artist_name || '';
}

/**
 * 从候选列表里挑最可信的一条；标题 / 歌手相似度不足直接判为未命中。
 *
 * @param {Array<object>|object} candidates
 * @param {{ title?: string, trackName?: string, artist?: string, artistName?: string }} query
 * @param {{ titleThreshold?: number, artistThreshold?: number }} [options]
 * @returns {{ candidate: object, score: number, titleScore: number, artistScore: number|null }|null}
 */
function pickBestCandidate(candidates, query, options = {}) {
  const list = Array.isArray(candidates) ? candidates : candidates ? [candidates] : [];
  const q = query && typeof query === 'object' ? query : {};
  const queryTitle = q.title || q.trackName || '';
  const queryArtist = q.artist || q.artistName || '';
  const opts = options && typeof options === 'object' ? options : {};
  const titleThreshold = Number.isFinite(opts.titleThreshold) ? opts.titleThreshold : 0.6;
  const artistThreshold = Number.isFinite(opts.artistThreshold) ? opts.artistThreshold : 0.45;

  let best = null;
  for (const candidate of list) {
    if (!candidate || typeof candidate !== 'object') continue;
    const titleScore = similarity(queryTitle, candidateTitle(candidate));
    if (titleScore < titleThreshold) continue;

    const artistText = candidateArtist(candidate);
    let artistScore = null;
    if (queryArtist && artistText) {
      artistScore = similarity(queryArtist, artistText);
      if (artistScore < artistThreshold) continue;
    }
    const score = artistScore === null ? titleScore : titleScore * 0.7 + artistScore * 0.3;
    if (!best || score > best.score) {
      best = { candidate, score, titleScore, artistScore };
    }
  }
  return best;
}

/** 秒 → 标准 LRC 时间戳 `[mm:ss.xx]`（永远非负、两位小数）。 */
function formatLrcTime(seconds) {
  const value = Number(seconds);
  const totalCentis = Math.max(0, Math.round((Number.isFinite(value) ? value : 0) * 100));
  const minutes = Math.floor(totalCentis / 6000);
  const secs = Math.floor((totalCentis % 6000) / 100);
  const centis = totalCentis % 100;
  return `[${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}]`;
}

function stripLeadingStamp(line) {
  return String(line || '').replace(/^\s*\[(?:\d{1,3}):\d{2}(?:[.:]\d{1,3})?\]\s*/, '').trim();
}

function isMetadataLine(line) {
  const text = stripLeadingStamp(line).replace(/^[\s\-–—•·*]+/, '').trim();
  if (!text) return true;
  if (METADATA_LINE_RE.test(text)) return true;
  if (COPYRIGHT_LINE_RE.test(text)) return true;
  return false;
}

/**
 * 把纯文本歌词按「字符长度加权」铺进 [6%, 94%] 的时长区间，输出标准 LRC。
 * - 丢弃空行、作词 / 作曲 / 版权 / 纯音乐提示等元信息行；
 * - 每行权重 = 去空白后的字符数（最少 1），行越长停留越久；
 * - 时间戳严格递增；极短时长下会扩大最小跨度，保证不重叠、不报错。
 *
 * @param {{ text?: string, durationSec?: number }} input
 * @returns {string} LRC 文本（没有可用行时返回空串）
 */
function buildLrcFromPlain(input = {}) {
  const raw = String((input && input.text) || '');
  const lines = raw
    .split(/\r?\n/)
    .map((line) => stripLeadingStamp(line))
    .filter((line) => line && !isMetadataLine(line));
  if (!lines.length) return '';

  const duration = Number(input && input.durationSec);
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : Math.max(12, lines.length * 4);

  const weights = lines.map((line) => Math.max(1, Array.from(line.replace(/\s+/g, '')).length));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || 1;

  const start = safeDuration * 0.06;
  let end = safeDuration * 0.94;
  // 超短时长（例如 1 秒却有 20 行）至少给每行 0.05s，宁可略微越界也不重叠。
  const minSpan = Math.max(0.5, lines.length * 0.05);
  if (end - start < minSpan) end = start + minSpan;
  const span = end - start;

  const out = [];
  let cursor = start;
  let lastCentis = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const centis = Math.max(lastCentis + 1, Math.round(cursor * 100));
    lastCentis = centis;
    out.push(`${formatLrcTime(centis / 100)} ${lines[i]}`);
    cursor += span * (weights[i] / totalWeight);
  }
  return out.join('\n');
}

/** 校验 / 清洗已有的 LRC 文本（LRCLIB syncedLyrics 与 AI 输出共用）。 */
function sanitizeLrc(raw) {
  const text = String(raw == null ? '' : raw).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rows = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!LRC_STAMP_RE.test(trimmed)) {
      LRC_STAMP_RE.lastIndex = 0;
      continue;
    }
    LRC_STAMP_RE.lastIndex = 0;
    const body = trimmed.replace(LRC_STAMP_RE, '').trim();
    LRC_STAMP_RE.lastIndex = 0;
    if (!body) continue;
    rows.push(trimmed);
  }
  return rows.length ? rows.join('\n') : '';
}

/**
 * 从大模型输出里提取纯 LRC：去掉 Markdown 代码块围栏、解释文字，
 * 只保留带 [mm:ss.xx] 的行；同时把 [mm:ss] 补成 [mm:ss.00]。
 */
function extractLrc(raw) {
  const text = String(raw == null ? '' : raw).replace(/```[a-zA-Z]*\n?/g, '').replace(/```/g, '');
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    const stamps = trimmed.match(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g);
    if (!stamps || !stamps.length) continue;
    const body = trimmed.replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, '').trim();
    if (!body) continue;
    const normalized = stamps.map((stamp) => {
      const match = stamp.match(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/);
      if (!match) return '';
      const frac = match[3] || '00';
      const centis = frac.length >= 3 ? frac.slice(0, 2) : frac.padEnd(2, '0');
      return `[${match[1].padStart(2, '0')}:${match[2]}.${centis}]`;
    }).filter(Boolean).join('');
    rows.push(`${normalized} ${body}`.trim());
  }
  return rows.join('\n');
}

// ---------------------------------------------------------------- 缓存键与磁盘缓存

/** 缓存键：title|artist|duration 的归一化串（duration 取整秒）。 */
function cacheKey(input = {}) {
  const duration = Number(input && input.duration);
  const seconds = Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0;
  return [normalizeForMatch(input && input.title), normalizeForMatch(input && input.artist), String(seconds)].join('|');
}

function normalizeCacheEntry(value) {
  if (!value || typeof value !== 'object') return null;
  const lrc = typeof value.lrc === 'string' ? value.lrc : '';
  if (!lrc) return null;
  // Legacy AI entries may remain on disk but are never returned as usable lyrics.
  if (!SOURCES.includes(value.source) && value.source !== 'ai') return null;
  const source = value.source;
  const at = Number(value.at);
  return { source, lrc, at: Number.isFinite(at) && at > 0 ? at : 0 };
}

/**
 * userData/lyrics-cache.json 的极简原子缓存。
 *
 * - 文件就是 `{ "<key>": { source, lrc, at } }` 的扁平对象；
 * - 写入走 temp + rename，进程中途退出不会留下半截 JSON；
 * - 读不出来（损坏 / 非法 JSON）时直接丢弃并重建空表；
 * - 超过 500 条按 at 升序淘汰最旧。
 */
class LyricsCache {
  constructor(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    this.filePath = typeof opts.filePath === 'string' ? opts.filePath : '';
    const max = Number(opts.maxEntries);
    this.maxEntries = Number.isFinite(max) && max > 0 ? Math.floor(max) : CACHE_MAX_ENTRIES;
    this.now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    this.entries = {};
    this.load();
  }

  load() {
    this.entries = {};
    if (!this.filePath) return this.entries;
    let raw = '';
    try {
      raw = fs.readFileSync(this.filePath, 'utf8');
    } catch {
      // 文件不存在是正常情况（首次播放），不重建也不报错。
      return this.entries;
    }
    try {
      const parsed = JSON.parse(raw);
      const data = parsed && typeof parsed === 'object' && parsed.entries && typeof parsed.entries === 'object'
        ? parsed.entries
        : parsed;
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('bad cache shape');
      for (const [key, value] of Object.entries(data)) {
        const entry = normalizeCacheEntry(value);
        if (entry && key) this.entries[key] = entry;
      }
      this.prune();
    } catch {
      // 损坏：丢弃重建，下一次写入会落盘新结构，旧坏文件不阻塞播放。
      this.entries = {};
      this.flush();
    }
    return this.entries;
  }

  get(input) {
    const entry = this.entries[cacheKey(input)];
    return entry && SOURCES.includes(entry.source) ? { ...entry } : null;
  }

  set(input, payload = {}) {
    const lrc = typeof payload.lrc === 'string' ? payload.lrc : '';
    if (!lrc) return null;
    if (!SOURCES.includes(payload.source)) return null;
    const source = payload.source;
    const entry = { source, lrc, at: this.now() };
    this.entries[cacheKey(input)] = entry;
    this.prune();
    this.flush();
    return { ...entry };
  }

  prune() {
    const keys = Object.keys(this.entries);
    if (keys.length <= this.maxEntries) return 0;
    const ordered = keys
      .map((key, index) => ({ key, index, at: this.entries[key].at || 0 }))
      .sort((a, b) => a.at - b.at || a.index - b.index);
    let removed = 0;
    while (ordered.length - removed > this.maxEntries) {
      delete this.entries[ordered[removed].key];
      removed += 1;
    }
    return removed;
  }

  flush() {
    if (!this.filePath) return false;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = this.filePath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.entries), 'utf8');
      fs.renameSync(tmp, this.filePath);
      return true;
    } catch {
      return false;
    }
  }

  clear() {
    this.entries = {};
    this.flush();
  }

  get size() {
    return Object.keys(this.entries).length;
  }
}

// ---------------------------------------------------------------- 联网取词

function buildLrclibUrl({ title, artist, duration }) {
  const params = new URLSearchParams();
  params.set('artist_name', String(artist || '').trim());
  params.set('track_name', String(title || '').trim());
  const seconds = Number(duration);
  if (Number.isFinite(seconds) && seconds > 0) params.set('duration', String(Math.round(seconds)));
  return `${LRCLIB_ENDPOINT}?${params.toString()}`;
}

function buildLyricsOvhUrl({ title, artist }) {
  return `${LYRICS_OVH_ENDPOINT}/${encodeURIComponent(String(artist || '').trim())}/${encodeURIComponent(String(title || '').trim())}`;
}

/** 带 UA / 超时 / 静默降级的 JSON 请求；任何异常都收敛成 reason，不抛。 */
async function requestJson(fetchImpl, url, options = {}) {
  if (typeof fetchImpl !== 'function') return { ok: false, reason: 'network', data: null };
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? Math.max(50, options.timeoutMs)
    : SOURCE_TIMEOUT_MS;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => {
        try {
          controller.abort();
        } catch {
          /* 已结束时忽略 */
        }
      }, timeoutMs)
    : null;
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: controller ? controller.signal : undefined,
    });
    if (!response || response.ok === false) {
      return { ok: false, reason: 'http', status: response ? response.status : 0, data: null };
    }
    const data = await response.json();
    return { ok: true, reason: 'ok', data };
  } catch (err) {
    const name = err && err.name ? String(err.name) : '';
    return { ok: false, reason: name === 'AbortError' || name === 'TimeoutError' ? 'timeout' : 'network', data: null };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchFromLrclib(input, fetchImpl, timeoutMs) {
  const query = { title: input.title, artist: input.artist };
  const response = await requestJson(fetchImpl, buildLrclibUrl(input), { timeoutMs });
  if (!response.ok) return { ok: false, reason: response.reason };
  const data = response.data;
  if (!data || typeof data !== 'object') return { ok: false, reason: 'not-found' };

  // LRCLIB 的 get 是精确接口，但仍要核对歌名 / 歌手，避免接口按模糊参数错配。
  const picked = pickBestCandidate([data], query);
  if (!picked) return { ok: false, reason: 'mismatch' };

  const synced = sanitizeLrc(data.syncedLyrics);
  if (synced) return { ok: true, source: 'lrclib', syncedLrc: synced, reason: 'ok' };

  const plain = typeof data.plainLyrics === 'string' ? data.plainLyrics.trim() : '';
  if (plain) {
    const duration = Number(input.duration) || Number(data.duration) || 0;
    const built = buildLrcFromPlain({ text: plain, durationSec: duration });
    if (built) return { ok: true, source: 'lrclib', syncedLrc: built, reason: 'ok' };
  }
  return { ok: false, reason: 'not-found' };
}

async function fetchFromLyricsOvh(input, fetchImpl, timeoutMs) {
  if (!input.title || !input.artist) return { ok: false, reason: 'not-found' };
  const response = await requestJson(fetchImpl, buildLyricsOvhUrl(input), { timeoutMs });
  if (!response.ok) return { ok: false, reason: response.reason };
  const lyrics = response.data && typeof response.data.lyrics === 'string' ? response.data.lyrics.trim() : '';
  if (!lyrics) return { ok: false, reason: 'not-found' };
  const built = buildLrcFromPlain({ text: lyrics, durationSec: Number(input.duration) || 0 });
  if (!built) return { ok: false, reason: 'not-found' };
  return { ok: true, source: 'lyricsovh', syncedLrc: built, reason: 'ok' };
}

/**
 * 统一取词入口：LRCLIB → lyrics.ovh → none。任何异常都静默降级，绝不抛出。
 *
 * @param {{ title?: string, artist?: string, duration?: number, fetchImpl?: Function, timeoutMs?: number }} input
 * @returns {Promise<{ ok: boolean, source: 'lrclib'|'lyricsovh'|'none', syncedLrc: string, reason: string }>}
 */
async function resolveLyrics(input = {}) {
  const data = input && typeof input === 'object' ? input : {};
  const title = String(data.title || '').trim();
  const artist = String(data.artist || '').trim();
  const fetchImpl = typeof data.fetchImpl === 'function'
    ? data.fetchImpl
    : typeof fetch === 'function'
      ? fetch
      : null;
  if (!title) return { ok: false, source: 'none', syncedLrc: '', reason: 'invalid' };

  const timeoutMs = Number.isFinite(data.timeoutMs) && data.timeoutMs > 0 ? data.timeoutMs : SOURCE_TIMEOUT_MS;
  const query = { title, artist, duration: Number(data.duration) || 0 };

  let lastReason = 'not-found';
  const primary = await fetchFromLrclib(query, fetchImpl, timeoutMs);
  if (primary.ok) return primary;
  lastReason = primary.reason || lastReason;

  const fallback = await fetchFromLyricsOvh(query, fetchImpl, timeoutMs);
  if (fallback.ok) return fallback;
  lastReason = fallback.reason || lastReason;

  return { ok: false, source: 'none', syncedLrc: '', reason: lastReason };
}

module.exports = {
  USER_AGENT,
  SOURCE_TIMEOUT_MS,
  CACHE_MAX_ENTRIES,
  LRCLIB_ENDPOINT,
  LYRICS_OVH_ENDPOINT,
  normalizeForMatch,
  similarity,
  pickBestCandidate,
  formatLrcTime,
  buildLrcFromPlain,
  sanitizeLrc,
  extractLrc,
  cacheKey,
  LyricsCache,
  resolveLyrics,
};