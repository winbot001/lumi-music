'use strict';

const { net } = require('electron');

const UA = 'LumiMusic/1.0 (Windows)';
const TIMEOUT = 9000;

async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT);
  try {
    const res = await net.fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: controller.signal,
      cache: 'no-cache',
    });
    if (!res.ok) {
      res.body?.cancel?.().catch(() => {});
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function upscaleArtwork(url) {
  if (!url) return '';
  return url.replace(/\/\d+x\d+bb\.(jpg|png|jpeg)$/i, '/600x600bb.$1').replace('/100x100bb', '/600x600bb');
}

/**
 * Apple iTunes Search API：免密钥、支持 CORS，返回 30 秒官方试听片段。
 */
async function itunesRequest(query, limit, country) {
  const url =
    'https://itunes.apple.com/search?term=' +
    encodeURIComponent(query) +
    '&media=music&entity=song&limit=' +
    limit +
    (country ? '&country=' + country : '');
  const json = await fetchJson(url);
  return Array.isArray(json.results) ? json.results : [];
}

async function searchItunes(query, limit = 26) {
  // 中区曲库经常会返回空（无试听授权），空了就依次换区和默认商店再试
  const regions = ['CN', 'US', ''];
  let rows = [];
  let responded = false;
  let failure;
  for (const country of regions) {
    try {
      rows = await itunesRequest(query, limit, country);
      responded = true;
    } catch (err) {
      failure = err;
      continue;
    }
    // 必须确认拿到了真的可播放（带 previewUrl）的结果才停止换区。
    // 只判断 rows.length 会在中区返回一堆无试听条目时提前终止，导致结果为空。
    if (rows.some((r) => r && r.previewUrl)) break;
  }
  if (!responded) throw failure;
  return rows
    .filter((r) => r && r.previewUrl)
    .map((r) => ({
      id: 'itunes-' + r.trackId,
      kind: 'online',
      provider: 'Apple Music 试听',
      title: r.trackName || '未知曲目',
      artist: r.artistName || '未知艺术家',
      album: r.collectionName || '',
      year: (r.releaseDate || '').slice(0, 4),
      cover: upscaleArtwork(r.artworkUrl100 || r.artworkUrl60 || ''),
      duration: r.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : 30,
      stream: r.previewUrl,
      shareUrl: r.trackViewUrl || '',
    }));
}

/**
 * Audius 公共 API：免密钥，可播放完整曲目（创意共享音乐）。
 */
async function searchAudius(query, limit = 20) {
  const hosts = await fetchJson('https://api.audius.co');
  const host = Array.isArray(hosts.data) && hosts.data.length ? hosts.data[hosts.data.length - 1] : null;
  if (!host) throw new Error('Audius 节点不可用');
  const url =
    host.replace(/\/$/, '') +
    '/v1/tracks/search?query=' +
    encodeURIComponent(query) +
    '&app_name=LumiMusic&limit=' +
    limit;
  const json = await fetchJson(url);
  const rows = Array.isArray(json.data) ? json.data : [];
  return rows
    .filter((t) => !t.is_delete && t.is_streamable !== false && t.is_available !== false)
    .map((t) => {
      const art = t.artwork && (t.artwork['480x480'] || t.artwork['150x150']);
      return {
        id: 'audius-' + t.id,
        kind: 'online',
        provider: 'Audius',
        title: t.title || '未知曲目',
        artist: (t.user && t.user.name) || '未知艺术家',
        album: '',
        year: (t.release_date || '').slice(0, 4),
        cover: art || '',
        duration: t.duration || 0,
        stream: host.replace(/\/$/, '') + '/v1/tracks/' + t.id + '/stream?app_name=LumiMusic',
        shareUrl: 'https://audius.co' + (t.permalink || ''),
      };
    });
}

async function search(payload) {
  const { query = '', source = 'itunes' } = payload || {};
  const q = String(query).trim();
  if (!q) return { ok: true, items: [] };

  try {
    if (source === 'audius') {
      const items = await searchAudius(q);
      return { ok: true, items, provider: 'Audius（完整曲目）' };
    }
    const items = await searchItunes(q);
    if (items.length) return { ok: true, items, provider: 'Apple Music（30 秒试听）' };
    // iTunes 没结果时兜底 Audius
    try {
      const alt = await searchAudius(q);
      if (alt.length) return { ok: true, items: alt, provider: 'Audius（完整曲目）' };
    } catch {
      /* ignore */
    }
    return { ok: true, items: [], provider: 'Apple Music（30 秒试听）' };
  } catch (err) {
    // iTunes 失败时兜底试一下 Audius
    if (source !== 'audius') {
      try {
        const items = await searchAudius(q);
        if (items.length) return { ok: true, items, provider: 'Audius（完整曲目）' };
      } catch {
        /* ignore */
      }
    }
    return { ok: false, error: String((err && err.message) || err), items: [] };
  }
}

/** 探测网络是否可用，用于界面上给出离线提示 */
async function probe() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT);
  try {
    const res = await net.fetch('https://itunes.apple.com/search?term=a&limit=1&media=music', {
      method: 'GET',
      signal: controller.signal,
      headers: { 'User-Agent': UA },
    });
    res.body?.cancel?.().catch(() => {});
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { search, probe };
