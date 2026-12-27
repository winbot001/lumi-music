'use strict';

/* ---------------------------------------------------------------
   Lumi · 播放器 / 窄屏 UI 纯逻辑（Phase 9）

   三块"只算不画"的契约，浏览器全局 LumiPlayerUi 与 Node module.exports 共用：

   1. buildFallbackLyrics：没有 LRC 同步歌词时只给「歌名 + 歌手」两行，
      不再塞专辑名 / 音频格式 / 时长 / 「暂无同步歌词」。
   2. computeLyricsShift：真实同步歌词的平滑向上滚动位移。当前演唱行始终停在
      可视区焦点位（默认 42% 高度），位移只允许 <= 0（向上），并夹在首尾之内。
   3. matchFrequentTracks：把 pet-memory.json 的 topTracks 按「歌名 / 歌手」
      匹配回本地曲库，按播放次数降序、去重、最多 10 条，并带上红心状态。

   纯函数无 DOM / 无 Electron 依赖，可直接 node --test。
---------------------------------------------------------------*/

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LumiPlayerUi = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  // 同步歌词当前行停在可视区 42% 高度，向上滚动时最耐看。
  const LYRICS_FOCUS_RATIO = 0.42;
  // 同步歌词滚动过渡：纯 compositor 的 transform + 柔和贝塞尔。
  const LYRICS_SCROLL_TRANSITION = 'transform 0.42s cubic-bezier(0.22, 0.8, 0.36, 1)';
  const FREQUENT_TRACK_LIMIT = 10;

  const AUDIO_EXT_RE = /\.(mp3|m4a|aac|flac|wav|ogg|opus|wma|ape|aiff?)$/i;

  function clamp(value, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
  }

  // 歌名 / 歌手归一化：忽略大小写、连续空白、常见音频扩展名。
  function normalizeLabel(value) {
    return String(value == null ? '' : value)
      .replace(AUDIO_EXT_RE, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  // A search is a metadata filter, not an exact recording resolver or play command.
  // Normalize the query once; each whitespace-delimited term must occur somewhere
  // in title, artist or album. Keep library ordering and separate recording rows.
  function createTrackSearchPredicate(query) {
    const normalize = value => String(value ?? '').replace(/\s+/gu, ' ').trim().toLowerCase();
    const q = normalize(query);
    if (!q) return () => true;
    const terms = [...new Set(q.split(' '))];
    return track => {
      const fields = [track?.title, track?.artist, track?.album].map(normalize);
      return terms.every(term => fields.some(field => field.includes(term)));
    };
  }

  // Keep existing 30-second ranking units. Credit only observed, plausible media
  // progress within the same track/source epoch, never wall-clock ticks or seeks.
  // Partial units are volatile and per track (bounded to avoid retaining old IDs).
  function createListenProgress() {
    const partial = new Map();
    let previous = null;
    function resetBaseline() { previous = null; }
    function clear() { previous = null; partial.clear(); }
    function sample({track, epoch, now, position, active, rate=1}) {
      if (!active || !track?.id || !Number.isFinite(now) ||
          !Number.isFinite(position) || position < 0 || !Number.isFinite(rate) || rate <= 0) {
        resetBaseline();
        return null;
      }
      const current = {id:track.id, epoch, now, position, rate};
      const last = previous;
      previous = current;
      if (!last || current.id !== last.id || epoch !== last.epoch || rate !== last.rate) return null;
      const elapsed = (now-last.now)/1000;
      const moved = (position-last.position)/rate;
      // A suspended renderer or implausible jump is deliberately undercounted.
      if (elapsed <= 0 || elapsed > 5 || moved <= 0 || moved > elapsed+0.35) return null;
      const credit = (partial.get(track.id)||0) + Math.min(moved,elapsed);
      partial.delete(track.id);
      if (credit >= 30) {
        if (credit > 30) partial.set(track.id,credit-30);
        return {kind:'listen',seconds:30,title:track.title,artist:track.artist};
      }
      partial.set(track.id,credit);
      if (partial.size > 512) partial.delete(partial.keys().next().value);
      return null;
    }
    return {sample,resetBaseline,clear};
  }

  // 旧曲库有缺少标题的记录，优先保留文件名。重复 id 会让队列定位到错误的行。
  function validTracks(input) {
    const ids = new Set();
    const tracks = [];
    for (const item of Array.isArray(input) ? input : []) {
      if (!item?.id || ids.has(item.id)) continue;
      ids.add(item.id);
      const filename = typeof item.path === 'string' ? item.path.split(/[\\/]/).pop() : '';
      tracks.push({
        ...item,
        title: String(item.title || filename || '未知曲目'),
        artist: String(item.artist || ''),
        album: String(item.album || ''),
      });
    }
    return tracks;
  }

  // Windows 文件选择器和拖放入口可能使用不同大小写、分隔符或相对路径段。
  function localPathKey(path) {
    if (typeof path !== 'string' || !path) return '';
    const parts = [];
    for (const part of path.toLowerCase().split(/[\\/]/)) {
      if (!part || part === '.') continue;
      if (part === '..' && parts.length > 1) parts.pop();
      else parts.push(part);
    }
    return parts.join('/');
  }

  function newLocalTracks(library, candidates) {
    const ids = new Set(library.map((track) => track.id));
    const paths = new Set(library.map((track) => localPathKey(track.path)));
    return candidates.filter((track) => {
      const key = localPathKey(track.path);
      if (!key || paths.has(key) || ids.has(track.id)) return false;
      ids.add(track.id);
      paths.add(key);
      return true;
    });
  }

  function hasSource(track) {
    return !!track?.id && typeof track.stream === 'string' && !!track.stream.trim();
  }

  // 旧版未保存队列时沿用曲库顺序。显式保存的空队列代表用户已清空。
  // 本地项引用当前曲库元数据，避免旧缓存中的标题、地址覆盖重新导入的版本。
  function restoreQueue(library, savedQueue) {
    const byId = new Map(library.map((track) => [track.id, track]));
    const byPath = new Map();
    for (const track of library) {
      if (track.path) byPath.set(localPathKey(track.path), track);
    }
    const source = Array.isArray(savedQueue) ? savedQueue : library;
    const seen = new Set();
    const queue = [];
    for (const entry of source) {
      const id = typeof entry === 'string' ? entry : entry?.id;
      const track = entry?.kind === 'online'
        ? validTracks([entry])[0]
        : byId.get(id) || byPath.get(localPathKey(entry?.path));
      if (!hasSource(track) || seen.has(track.id)) continue;
      seen.add(track.id);
      queue.push(track);
    }
    return queue;
  }

  function queueNext(queue, current, track) {
    if (track.id === current?.id) return queue;
    const reordered = queue.filter((item) => item.id !== track.id);
    const index = current ? reordered.findIndex((item) => item.id === current.id) : -1;
    reordered.splice(index + 1, 0, track);
    return reordered;
  }

  function fallbackIdleLines() {
    return [
      { time: null, text: '选择一首歌曲开始聆听', muted: false },
      { time: null, text: '资料库 · 我喜欢的 · 在线音乐', muted: true },
    ];
  }

  // 右列常驻「歌名 + 歌手」块已经承担标题信息，歌词区不再重复歌名 / 歌手；
  // 没有 LRC 时只给两行低调解说占位，避免右列同一行信息出现两次、也不留空白大块。
  function fallbackPlaceholderLines() {
    return [
      { time: null, text: '暂时没有同步歌词', muted: true },
      { time: null, text: '可换一首歌，或稍后重放再试', muted: true },
    ];
  }

  // 没有 LRC 时只保留两行占位（歌名 / 歌手由右列常驻块负责）。
  // demoLyrics 是皮肤演示用的手写行，保持原有语义。
  function buildFallbackLyrics(track) {
    if (!track || typeof track !== 'object' || Array.isArray(track)) return fallbackIdleLines();
    if (Array.isArray(track.demoLyrics) && track.demoLyrics.length) {
      return track.demoLyrics.map((text) => ({ time: null, text: String(text), muted: false }));
    }
    return fallbackPlaceholderLines();
  }

  /*
    计算同步歌词轨道需要向上位移多少像素。

    options:
      metrics: [{ top, height }] 每行相对轨道顶部的几何位置（浏览器 offsetTop/offsetHeight）
      viewportHeight: 歌词可视窗口高度
      activeIdx: 当前演唱行下标
      focusRatio: 焦点位置比例，默认 0.42

    返回值 <= 0。内容不足一屏时不滚动；行到末尾时最多滚到"最后一行居中在焦点位"。
  */
  function computeLyricsShift(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const metrics = Array.isArray(opts.metrics) ? opts.metrics : [];
    const viewportHeight = Math.max(0, Number(opts.viewportHeight) || 0);
    if (!metrics.length || viewportHeight <= 0) return 0;

    const ratio = clamp(Number.isFinite(opts.focusRatio) ? opts.focusRatio : LYRICS_FOCUS_RATIO, 0, 1);
    const activeIdx = Math.round(clamp(Number(opts.activeIdx) || 0, 0, metrics.length - 1));

    const last = metrics[metrics.length - 1] || { top: 0, height: 0 };
    const contentHeight = Math.max(0, Number(last.top) || 0) + Math.max(0, Number(last.height) || 0);
    // 轨道尾部留白，让最后一行也能滚到焦点位。
    const tailPadding = viewportHeight * (1 - ratio);
    // 位移下限（负数）：最多滚到「最后一行 + 尾部留白」刚好铺满取景框。
    const maxUp = Math.min(0, viewportHeight - (contentHeight + tailPadding));

    const active = metrics[activeIdx] || { top: 0, height: 0 };
    const activeCenter = Math.max(0, Number(active.top) || 0) + Math.max(0, Number(active.height) || 0) / 2;
    const desired = viewportHeight * ratio - activeCenter;
    const shift = Math.max(maxUp, Math.min(0, desired));
    return Math.round(shift * 100) / 100;
  }

  function normalizedTopTracks(input) {
    const list = Array.isArray(input) ? input : [];
    return list
      .map((item, index) => {
        const entry = item && typeof item === 'object' ? item : {};
        return {
          name: String(entry.name == null ? '' : entry.name).trim(),
          artist: String(entry.artist == null ? '' : entry.artist).trim(),
          count: Math.max(0, Math.round(Number(entry.count) || 0)),
          index,
        };
      })
      .filter((entry) => entry.name && entry.count > 0)
      .sort((a, b) => (b.count - a.count) || (a.index - b.index));
  }

  /*
    把常听记录匹配回本地曲库。

    options:
      topTracks: pet-memory.json 的 topTracks（{ name, artist, count }）
      library:   本地曲库（{ id, title, artist }）
      liked:     state.liked 映射（{ [id]: true }）
      limit:     默认 10

    规则：按播放次数降序；歌名归一化后必须相同；两边都有歌手时歌手也要相同
    （任一侧缺歌手时只按歌名匹配）；同一首歌只出现一次；保留红心状态。
  */
  function matchFrequentTracks(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const library = Array.isArray(opts.library) ? opts.library : [];
    const liked = opts.liked && typeof opts.liked === 'object' ? opts.liked : {};
    const limit = Number.isFinite(opts.limit) && opts.limit > 0
      ? Math.floor(opts.limit)
      : FREQUENT_TRACK_LIMIT;

    const seenIds = new Set();
    const pool = [];
    for (const track of library) {
      if (!track || typeof track !== 'object' || !track.id || seenIds.has(track.id)) continue;
      seenIds.add(track.id);
      const title = normalizeLabel(track.title);
      const artist = normalizeLabel(track.artist);
      pool.push({ track, title, artist, key: title + '\u0000' + artist });
    }

    const seenKeys = new Set();
    const result = [];
    for (const entry of normalizedTopTracks(opts.topTracks)) {
      const nameKey = normalizeLabel(entry.name);
      const artistKey = normalizeLabel(entry.artist);
      const hit = pool.find((candidate) => {
        if (candidate.title !== nameKey) return false;
        if (!artistKey || !candidate.artist) return true;
        return candidate.artist === artistKey;
      });
      if (!hit || seenKeys.has(hit.key)) continue;
      seenKeys.add(hit.key);
      result.push({
        track: hit.track,
        title: hit.track.title,
        artist: hit.track.artist || '',
        count: entry.count,
        liked: !!liked[hit.track.id],
      });
      if (result.length >= limit) break;
    }
    return result;
  }

  // Recover only source/decoder failures. Do not auto-start from a preload,
  // override a deliberate pause, or skip on a permission/autoplay block.
  function isSkippablePlaybackFailure(error, mediaError, track) {
    if (['AbortError','NotAllowedError','SecurityError'].includes(error?.name)) return false;
    const code = Number(error?.code || mediaError?.code || 0);
    if (code === 1) return false;
    if (code === 3 || code === 4 || error?.name === 'NotSupportedError') return true;
    return track?.kind === 'local' && (code === 2 || error?.name === 'PlaybackTimeoutError' || code === 0);
  }
  function nextPlayableCandidate(queue, index, currentId, failedIds, {shuffle=false,repeat=0,random=Math.random}={}) {
    if (!Array.isArray(queue) || !queue.length) return -1;
    const failed=failedIds instanceof Set?failedIds:new Set(failedIds||[]);
    const eligible=i=>hasSource(queue[i])&&queue[i].id!==currentId&&!failed.has(queue[i].id);
    if(shuffle){const available=queue.map((_,i)=>i).filter(eligible);return available.length?available[Math.min(available.length-1,Math.max(0,Math.floor(random()*available.length)))]:-1;}
    const start=Number.isInteger(index)?index:-1;
    for(let offset=1;offset<=queue.length;offset++){
      let i=start+offset;if(i>=queue.length){if(repeat===0)break;i%=queue.length;}
      if(i>=0&&eligible(i))return i;
    }
    return -1;
  }

  return {
    isSkippablePlaybackFailure, nextPlayableCandidate,
    LYRICS_FOCUS_RATIO,
    LYRICS_SCROLL_TRANSITION,
    FREQUENT_TRACK_LIMIT,
    clamp,
    normalizeLabel,
    createTrackSearchPredicate,
    createListenProgress,
    validTracks,
    hasSource,
    localPathKey,
    newLocalTracks,
    restoreQueue,
    queueNext,
    buildFallbackLyrics,
    computeLyricsShift,
    matchFrequentTracks,
  };
});
