'use strict';

const QUERIES = new Set(['current', 'next', 'queue-count', 'progress', 'volume', 'mode']);

function parsePlayerQuery(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.normalize('NFKC').trim().replace(/[。?？!！]+$/g, '').trim()
    .replace(/^(?:Lumi|小露)[，,\s]*/i, '').replace(/^(?:请问|帮我看看|帮我查一下|请)\s*/, '');
  const patterns = [
    ['current', /^(?:现在|正在|当前)(?:播放|放|听)(?:的|是)?(?:什么|哪首)(?:歌|曲)?$/],
    ['next', /^(?:下一首|下一曲|下首歌)(?:会播放|会放|是|播放)?(?:什么|哪首)(?:歌|曲)?$|^(?:接下来|接着)(?:播放|放)(?:什么|哪首)(?:歌|曲)?$/],
    ['queue-count', /^(?:待播队列|播放队列|队列)(?:里|中)?(?:还有|有|剩)?(?:多少|几)(?:首|首歌|首曲|首音乐)$/],
    ['progress', /^(?:这首歌|这首曲|当前歌曲|现在)(?:已经|还)?(?:播放|放|听)(?:了|到)?(?:多久|哪儿|哪里|哪|多少)$|^(?:播放进度|进度)(?:是多少|多少|到哪了)?$/],
    ['volume', /^(?:现在|当前)?(?:的)?音量(?:是)?(?:多少|多少了|多大)$/],
    ['mode', /^(?:现在|当前)?(?:的)?(?:播放模式|循环模式)(?:是)?(?:什么|哪种|哪个)$/],
  ];
  return patterns.find(([, pattern]) => pattern.test(text))?.[0] || null;
}

function text(value) {
  return typeof value === 'string' ? value.replace(/[\r\n\t]/g, ' ').trim().slice(0, 100) : '';
}
function seconds(n) { return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.min(86400, Math.floor(n)) : null; }
function sanitizeQueryData(query, raw) {
  if (!QUERIES.has(query) || !raw || typeof raw !== 'object') return null;
  if (query === 'current') return { hasTrack: raw.hasTrack === true, title: text(raw.title), artist: text(raw.artist), playing: raw.playing === true };
  if (query === 'next') {
    const kind = ['known', 'shuffle', 'repeat', 'end', 'empty'].includes(raw.kind) ? raw.kind : null;
    return kind ? { kind, title: text(raw.title), artist: text(raw.artist) } : null;
  }
  if (query === 'queue-count') {
    return Number.isInteger(raw.count) && raw.count >= 0 ? { count: Math.min(raw.count, 100000) } : null;
  }
  if (query === 'progress') {
    const position = seconds(raw.position);
    return position === null ? null : { hasTrack: raw.hasTrack === true, position, duration: seconds(raw.duration) };
  }
  if (query === 'volume') {
    return typeof raw.volume === 'number' && Number.isFinite(raw.volume) && raw.volume >= 0 && raw.volume <= 1
      ? { volume: Math.round(raw.volume * 100), muted: raw.muted === true } : null;
  }
  const mode = ['order', 'shuffle', 'single', 'loop'].includes(raw.mode) ? raw.mode : null;
  return mode ? { mode } : null;
}
function time(seconds) {
  const m = Math.floor(seconds / 60), s = seconds % 60;
  return m + ' 分 ' + String(s).padStart(2, '0') + ' 秒';
}
function song(data) { return '《' + (data.title || '未命名曲目') + '》' + (data.artist ? ' · ' + data.artist : ''); }
function formatPlayerQuery(query, data) {
  if (!data) return '暂时没有收到播放器的实时状态，请稍后重试。';
  switch (query) {
    case 'current': return data.hasTrack ? (data.playing ? '正在播放' : '当前暂停在') + song(data) + '。' : '当前没有选中音乐。';
    case 'next':
      if (data.kind === 'shuffle') return '当前是随机播放，下一首尚未确定。';
      if (data.kind === 'empty') return '播放队列为空，还没有下一首。';
      if (data.kind === 'end') return '已经到顺序播放队列末尾，当前曲目结束后会停止。';
      return (data.kind === 'repeat' ? '当前单曲循环，会继续播放' : '下一首将播放') + song(data) + '。';
    case 'queue-count': return '当前播放队列共有 ' + data.count + ' 首音乐。';
    case 'progress': return !data.hasTrack ? '当前没有选中音乐。' : '当前播放进度 ' + time(data.position) + (data.duration === null ? '；总时长暂不可用。' : ' / ' + time(data.duration) + '。');
    case 'volume': return data.muted ? '现在已静音，记忆音量为 ' + data.volume + '%。' : '当前音量 ' + data.volume + '%。';
    case 'mode': return '当前是' + ({ order: '顺序播放', shuffle: '随机播放', single: '单曲循环', loop: '列表循环' }[data.mode]) + '。';
    default: return '暂时无法取得状态。';
  }
}

module.exports = { QUERIES, parsePlayerQuery, sanitizeQueryData, formatPlayerQuery };
