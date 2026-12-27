'use strict';

/**
 * LumiMusic · 包 B：安全的「整理失效曲目与缓存」纯逻辑内核。
 *
 * 产品底线（这段注释就是契约）：
 * 1. 只清理 state.json 里已经失效的**元数据条目**，绝不删除硬盘上的任何音乐文件；
 * 2. 只清理 userData/covers 下本程序自己生成的、没有任何现存曲目引用的
 *    `cover-*.{jpg,jpeg,png,webp}` 缓存，绝不递归、绝不跟随符号链接、绝不碰
 *    用户放进来的其他文件；
 * 3. 在线曲目（`kind: 'online'` 或 `online:` 前缀 / http 流）原样保留。
 *
 * 文件系统通过参数注入，主进程传真实 node:fs，单测传临时目录替身，
 * 因此 `node --test` 可以完整覆盖「删什么 / 留什么」。
 */

const fs = require('node:fs');
const path = require('node:path');

/** 本程序生成的封面缓存命名规则：cover-<hash>.{jpg,jpeg,png,webp}。 */
const COVER_NAME_RE = /^cover-[a-zA-Z0-9_-]+\.(?:jpe?g|png|webp)$/;
const COVER_URL_PREFIX = 'lumi://cover/';
const ONLINE_PREFIX = 'online:';

// ---------------------------------------------------------------- 曲目判定

/** 在线曲目：任何情况下都保留，不参与本地文件存在性检查。 */
function isOnlineTrack(track) {
  if (!track || typeof track !== 'object') return false;
  if (String(track.kind || '').toLowerCase() === 'online') return true;
  const id = String(track.id || '');
  const stream = String(track.stream || '');
  const p = String(track.path || '');
  if (id.startsWith(ONLINE_PREFIX) || p.startsWith(ONLINE_PREFIX) || stream.startsWith(ONLINE_PREFIX)) return true;
  return /^https?:\/\//i.test(stream);
}

function trackPath(track) {
  return track && typeof track === 'object' && typeof track.path === 'string' ? track.path.trim() : '';
}

/**
 * 需要检查本地文件的曲目：有真实路径、非在线、非空。
 * 没有 path 的条目（例如演示曲目 / 历史脏数据）一律保留，避免误删。
 */
function isLocalFileTrack(track) {
  if (!track || typeof track !== 'object') return false;
  if (isOnlineTrack(track)) return false;
  const p = trackPath(track);
  if (!p) return false;
  // 必须是绝对路径，避免相对路径被当作「已失效」误删。
  return path.isAbsolute(p);
}

function trackKey(track) {
  if (!track || typeof track !== 'object') return '';
  return String(track.id || '') || trackPath(track);
}

// ---------------------------------------------------------------- 曲目整理

// 光是盘符在线不能证明原曲库在线。仅当同一目录内另有已知曲目仍可访问、
// 且目录本身仍可访问时，才整理确实缺失的文件。否则保留元数据。
function classifyAvailability(tracks, fsImpl = fs) {
  const states = new Map(), confirmedFolders = new Set(), folderChecks = new Map();
  const folderKey = file => {
    const dir = path.dirname(file);
    return process.platform === 'win32' ? dir.toLowerCase() : dir;
  };
  for (const track of Array.isArray(tracks) ? tracks : []) {
    if (!isLocalFileTrack(track)) continue;
    const file = trackPath(track);
    if (states.has(file)) continue;
    try {
      const stat = fsImpl.statSync(file);
      if (stat && typeof stat.isFile === 'function' && stat.isFile()) {
        states.set(file, 'present');
        confirmedFolders.add(folderKey(file));
      } else states.set(file, 'deferred');
    } catch (error) {
      states.set(file, error?.code === 'ENOENT' || error?.code === 'ENOTDIR' ? 'missing' : 'deferred');
    }
  }
  for (const [file, state] of states) {
    if (state !== 'missing') continue;
    const folder = folderKey(file);
    if (!confirmedFolders.has(folder)) { states.set(file, 'deferred'); continue; }
    if (!folderChecks.has(folder)) {
      let accessible = false;
      try { accessible = fsImpl.statSync(path.dirname(file)).isDirectory(); } catch {}
      folderChecks.set(folder, accessible);
    }
    if (!folderChecks.get(folder)) states.set(file, 'deferred');
  }
  return states;
}

/**
 * 把一组曲目按「硬盘上文件是否仍存在」分成 kept / removed。
 * @param {Array} tracks
 * @param {(filePath: string) => boolean} exists 存在性判定（注入便于测试）
 */
function filterTracks(tracks, exists) {
  const list = Array.isArray(tracks) ? tracks : [];
  const states = typeof exists === 'function' ? null : classifyAvailability(list);
  const existsFn = typeof exists === 'function' ? exists : file => states.get(file) !== 'missing';
  const kept = [];
  const removed = [];
  for (const track of list) {
    if (!track || typeof track !== 'object') continue; // 损坏条目直接丢弃
    if (!isLocalFileTrack(track)) {
      kept.push(track); // 在线 / 无路径 / 非绝对路径：原样保留
      continue;
    }
    let ok = false;
    try {
      ok = existsFn(trackPath(track)) === true;
    } catch {
      ok = true; // 检查本身失败时保守保留，宁可漏清不可误删
    }
    if (ok) kept.push(track);
    else removed.push(track);
  }
  return { kept, removed };
}

/** 只找出失效的本地曲目，不修改任何数据。 */
function findMissingTracks(tracks, exists) {
  return filterTracks(tracks, exists).removed;
}

// ---------------------------------------------------------------- 封面引用

/** 从 `lumi://cover/cover-xxx.jpg` 里取出缓存文件名；不是本程序缓存则返回空串。 */
function coverKey(value) {
  if (typeof value !== 'string') return '';
  const clean = value.split('?')[0].split('#')[0].trim();
  if (!clean) return '';
  let name = '';
  if (clean.startsWith(COVER_URL_PREFIX)) name = clean.slice(COVER_URL_PREFIX.length);
  else name = path.basename(clean);
  try {
    name = decodeURIComponent(name);
  } catch {
    return '';
  }
  if (!name || name !== path.basename(name)) return '';
  return COVER_NAME_RE.test(name) ? name : '';
}

/** 现存曲目引用到的全部封面缓存文件名。 */
function collectCoverRefs(tracks) {
  const refs = new Set();
  for (const track of Array.isArray(tracks) ? tracks : []) {
    const keys = [coverKey(track && track.cover), coverKey(track && track.coverUrl), coverKey(track && track.artwork)];
    for (const key of keys) if (key) refs.add(key);
  }
  return refs;
}

/** 列出 covers 目录里本程序生成、可安全清理的封面缓存。 */
function listCoverFiles(coverDir, fsImpl = fs) {
  const out = [];
  if (typeof coverDir !== 'string' || !coverDir) return out;
  let entries = [];
  try {
    entries = fsImpl.readdirSync(coverDir, { withFileTypes: true });
  } catch {
    return out; // 目录不存在：没有可清理的缓存
  }
  for (const entry of entries) {
    if (!entry || typeof entry.name !== 'string') continue;
    if (typeof entry.isFile === 'function' && !entry.isFile()) continue;
    if (!COVER_NAME_RE.test(entry.name)) continue;
    let size = 0;
    try {
      const stat = fsImpl.statSync(path.join(coverDir, entry.name));
      size = Number.isFinite(stat && stat.size) ? Math.max(0, stat.size) : 0;
    } catch {
      size = 0;
    }
    out.push({ name: entry.name, size });
  }
  return out;
}

/** 计划清理：没有任何现存曲目引用的缓存封面。 */
function planCoverCleanup({ files = [], refs = new Set() } = {}) {
  const referenced = refs instanceof Set ? refs : new Set(Array.isArray(refs) ? refs : []);
  const remove = [];
  const keep = [];
  for (const file of Array.isArray(files) ? files : []) {
    const name = file && file.name;
    if (!name || !COVER_NAME_RE.test(name)) {
      keep.push(file);
      continue;
    }
    if (referenced.has(name)) keep.push(file);
    else remove.push({ name, size: Number.isFinite(file.size) ? file.size : 0 });
  }
  const bytes = remove.reduce((sum, item) => sum + (Number(item.size) || 0), 0);
  return { remove, keep, bytes };
}

/**
 * 把缓存文件名解析成 covers 目录内的绝对路径；任何越界 / 非法命名都返回空串，
 * 这是「绝不删除用户文件」的最后一道闸门。
 */
function safeCoverPath(coverDir, name, pathImpl = path) {
  if (typeof coverDir !== 'string' || !coverDir) return '';
  if (typeof name !== 'string' || !name) return '';
  if (name !== pathImpl.basename(name)) return '';
  if (!COVER_NAME_RE.test(name)) return '';
  const base = pathImpl.resolve(coverDir);
  const full = pathImpl.resolve(base, name);
  if (pathImpl.dirname(full) !== base) return '';
  return full;
}

/** 真正删除计划内的孤立封面；只 unlink 通过 safeCoverPath 校验的文件。 */
function removeCoverFiles(coverDir, names, fsImpl = fs, pathImpl = path) {
  const removed = [];
  const failed = [];
  let bytes = 0;
  for (const item of Array.isArray(names) ? names : []) {
    const name = typeof item === 'string' ? item : item && item.name;
    const full = safeCoverPath(coverDir, name, pathImpl);
    if (!full) {
      failed.push({ name, reason: 'unsafe-name' });
      continue;
    }
    let size = 0;
    try {
      const stat = fsImpl.statSync(full);
      size = Number.isFinite(stat && stat.size) ? Math.max(0, stat.size) : 0;
    } catch {
      size = 0;
    }
    try {
      fsImpl.unlinkSync(full);
      removed.push(name);
      bytes += size;
    } catch (err) {
      failed.push({ name, reason: (err && err.code) || 'unlink-failed' });
    }
  }
  return { removed, failed, bytes };
}

// ---------------------------------------------------------------- 一站式整理

function formatBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value < 1024) return value + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
  if (value < 1024 * 1024 * 1024) return (value / (1024 * 1024)).toFixed(1) + ' MB';
  return (value / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

/** 面向设置页的一句话结果摘要。 */
function formatTidySummary(summary) {
  const data = summary && typeof summary === 'object' ? summary : {};
  const removedTracks = Math.max(0, Number(data.removedTracks) || 0);
  const removedCovers = Math.max(0, Number(data.removedCovers) || 0);
  const freed = formatBytes(data.freedBytes);
  const deferredTracks = Math.max(0, Number(data.deferredTracks) || 0);
  const deferredHint = deferredTracks ? '暂时保留 '+deferredTracks+' 首无法确认的曲目（原目录可能离线或已移动）。' : '';
  if (!removedTracks && !removedCovers) {
    return deferredHint || '曲库很干净：没有失效曲目，也没有孤立封面缓存。';
  }
  const parts = [];
  if (removedTracks) {
    parts.push(
      '移除 ' +
        removedTracks +
        ' 首失效曲目（曲库 ' +
        (Number(data.removedFromLibrary) || 0) +
        ' 条 / 队列 ' +
        (Number(data.removedFromQueue) || 0) +
        ' 条）'
    );
  }
  if (removedCovers) parts.push('清理 ' + removedCovers + ' 个孤立封面缓存（' + freed + '）');
  return '已整理：' + parts.join('，') + '。音乐文件本身一个都没动。' + deferredHint;
}

function uniqueTrackKeys(tracks) {
  const ids = new Set();
  const paths = new Set();
  for (const track of Array.isArray(tracks) ? tracks : []) {
    const key = trackKey(track);
    if (!key) continue;
    const id = String(track.id || '');
    if (id) ids.add(id);
    const p = trackPath(track);
    if (p) paths.add(p);
  }
  return { ids: Array.from(ids), paths: Array.from(paths) };
}

/**
 * 一站式整理：先清失效曲目元数据，再清孤立封面缓存，最后给出中文摘要。
 * 返回的结果包含整理后的 library / queue，主进程直接落盘即可。
 *
 * @param {object} options
 * @param {object} options.data state.json 里的数据（含 library / queue）
 * @param {string} options.coverDir userData/covers
 * @param {object} [options.fs] node:fs 形状的注入实现
 * @param {(p: string) => boolean} [options.exists] 文件存在性判定
 */
function tidyLibrary({ data, coverDir, fs: fsImpl = fs, exists } = {}) {
  const source = data && typeof data === 'object' ? data : {};
  const checked = new Map();
  const states = typeof exists === 'function' ? null : classifyAvailability([
    ...(Array.isArray(source.library) ? source.library : []),
    ...(Array.isArray(source.queue) ? source.queue : []),
  ], fsImpl);
  const check = typeof exists === 'function' ? exists : file => states.get(file) !== 'missing';
  function existsFn(file) {
    if (!checked.has(file)) checked.set(file, check(file));
    return checked.get(file);
  }

  const libraryResult = filterTracks(source.library, existsFn);
  const queueResult = filterTracks(source.queue, existsFn);
  const removedTracks = [...libraryResult.removed, ...queueResult.removed];
  const keys = uniqueTrackKeys(removedTracks);

  // 封面引用只认「整理后仍然存在的曲目」。
  const aliveTracks = [...libraryResult.kept, ...queueResult.kept];
  const refs = collectCoverRefs(aliveTracks);
  const files = listCoverFiles(coverDir, fsImpl);
  const plan = planCoverCleanup({ files, refs });
  const cleanup = removeCoverFiles(
    coverDir,
    plan.remove.map((item) => item.name),
    fsImpl
  );

  const summary = {
    ok: true,
    library: libraryResult.kept,
    queue: queueResult.kept,
    removedFromLibrary: libraryResult.removed.length,
    removedFromQueue: queueResult.removed.length,
    removedTracks: keys.ids.length || keys.paths.length,
    deferredTracks: states ? [...states.values()].filter(state => state === 'deferred').length : 0,
    removedIds: keys.ids,
    removedPaths: keys.paths,
    removedCovers: cleanup.removed.length,
    removedCoverNames: cleanup.removed.slice(),
    failedCovers: cleanup.failed.slice(),
    freedBytes: cleanup.bytes,
    scannedCovers: files.length,
    referencedCovers: refs.size,
    keptCovers: Math.max(0, files.length - cleanup.removed.length),
    coverDir: typeof coverDir === 'string' ? coverDir : '',
    // 显式写清楚：本次操作从未删除任何音乐文件。
    deletedMusicFiles: 0,
  };
  summary.changed =
    summary.removedFromLibrary > 0 || summary.removedFromQueue > 0 || summary.removedCovers > 0;
  summary.message = formatTidySummary(summary);
  return summary;
}

module.exports = {
  COVER_NAME_RE,
  COVER_URL_PREFIX,
  isOnlineTrack,
  isLocalFileTrack,
  trackPath,
  trackKey,
  filterTracks,
  findMissingTracks,
  coverKey,
  collectCoverRefs,
  listCoverFiles,
  planCoverCleanup,
  safeCoverPath,
  removeCoverFiles,
  formatBytes,
  formatTidySummary,
  tidyLibrary,
};
