'use strict';

/* ---------------------------------------------------------------
   Lumi · local minimal memory (Phase 6)

   One tiny JSON file in userData, never leaving the machine:

     userData/pet-memory.json

   Design rules
     - no network, no telemetry, no file paths, no playlist contents;
     - atomic write (tmp + rename) so a crash cannot truncate the file;
     - a corrupt file is copied to pet-memory.corrupt.json and replaced
       with safe defaults, so the app never fails to boot;
     - every public method accepts an optional `now` so the whole
       day-rollover / close-hour behaviour is unit testable.

   Shape (version 1):

     {
       "version": 1,
       "displayName": "Lumi",
       "firstSeenDate": "YYYY-MM-DD",
       "seenDays": 1,
       "lastOpenDate": "YYYY-MM-DD",
       "lastCloseHour": null,
       "previousCloseHour": null,
       "totalListenSec": 0,
       "artistCounts": {},
       "trackCounts": {},
       "topArtists": [],
       "topTracks": [],
       "pokeCountToday": 0,
       "focusCompletedTotal": 0,
       "woodenFishCount": 0,
       "affinity": 30
     }

   Top lists are derived from the counts on every write, so the file can
   never drift between "counts" and "tops". `recordListen` is called by the
   app for each completed 30-second unit of observed track progress; each call adds one count unit,
   which makes Top 5 lists approximate listening time, not play/repeat counts.
--------------------------------------------------------------- */

const fs = require('node:fs');
const path = require('node:path');

const VERSION = 1;
const DEFAULT_DISPLAY_NAME = 'Lumi';
const TOP_LIMIT = 5;
const AFFINITY_START = 30;
const AFFINITY_MIN = 0;
const AFFINITY_MAX = 100;
// 连戳回落时的友好下限：关系度不会因为手欠被清零，也不做“关机惩罚”。
const POKE_FLOOR = 20;
const POKE_WINDOW_MS = 6000;
const POKE_OVERHEAT_COUNT = 5;
const LISTEN_SESSION_CAP_SEC = 6 * 60 * 60;
const MAX_ARTIST_LEN = 80;
const MAX_TITLE_LEN = 120;
const TRACK_SEPARATOR = ' · ';
// 木鱼功德计数上限：够大（正常一辈子敲不满）但能挡住脏文件里的天文数字。
const WOODEN_FISH_MAX = 100000000;

const AFFINITY_TIERS = Object.freeze({
  newcomer: Object.freeze({ min: 0, max: 34, label: '初见' }),
  familiar: Object.freeze({ min: 35, max: 69, label: '熟络' }),
  close: Object.freeze({ min: 70, max: 100, label: '亲近' }),
});

const NOISE_NAMES = new Set([
  '',
  'unknown',
  'unknown artist',
  'unknown title',
  'undefined',
  'null',
  'nan',
  'n/a',
  'various artists',
  '未知',
  '未知歌手',
  '未知艺术家',
  '未知曲目',
  '未知专辑',
  '无名曲',
  '群星',
]);

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function toInt(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
}

function nonNegativeInt(value, fallback = 0) {
  return Math.max(0, toInt(value, fallback));
}

function localDayKey(now) {
  const date = new Date(Number(now));
  const safe = Number.isFinite(date.getTime()) ? date : new Date();
  return (
    safe.getFullYear() +
    '-' +
    String(safe.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(safe.getDate()).padStart(2, '0')
  );
}

function isDayKey(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isValidHour(value) {
  const hour = Number(value);
  return Number.isInteger(hour) && hour >= 0 && hour <= 23;
}

function affinityTier(affinity) {
  const value = Number(affinity);
  const safe = Number.isFinite(value) ? clamp(value, AFFINITY_MIN, AFFINITY_MAX) : AFFINITY_START;
  if (safe < AFFINITY_TIERS.familiar.min) return 'newcomer';
  if (safe < AFFINITY_TIERS.close.min) return 'familiar';
  return 'close';
}

function cleanName(value, maxLength) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = String(value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
  if (!text) return '';
  if (NOISE_NAMES.has(text.toLowerCase())) return '';
  return text;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeDefaults(now, displayName) {
  const today = localDayKey(now);
  return {
    version: VERSION,
    displayName: cleanName(displayName, 32) || DEFAULT_DISPLAY_NAME,
    firstSeenDate: today,
    seenDays: 1,
    lastOpenDate: today,
    lastCloseHour: null,
    previousCloseHour: null,
    totalListenSec: 0,
    artistCounts: {},
    trackCounts: {},
    topArtists: [],
    topTracks: [],
    pokeCountToday: 0,
    focusCompletedTotal: 0,
    woodenFishCount: 0,
    affinity: AFFINITY_START,
  };
}

function sanitizeCounts(input) {
  const counts = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return counts;
  for (const [rawKey, rawCount] of Object.entries(input)) {
    const count = nonNegativeInt(rawCount, 0);
    if (count <= 0) continue;
    const key = String(rawKey).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!key) continue;
    counts[key.slice(0, MAX_TITLE_LEN + MAX_ARTIST_LEN + TRACK_SEPARATOR.length)] = count;
  }
  return counts;
}

function sortEntries(entries) {
  return entries.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    // Plain code-point ordering keeps the output deterministic across ICU builds.
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

function topArtistsFrom(counts) {
  return sortEntries(
    Object.entries(counts)
      .map(([name, count]) => ({ name, count }))
      .filter((entry) => entry.name && entry.count > 0)
  ).slice(0, TOP_LIMIT);
}

function topTracksFrom(counts) {
  return sortEntries(
    Object.entries(counts)
      .map(([key, count]) => {
        const splitAt = key.indexOf(TRACK_SEPARATOR);
        const title = splitAt >= 0 ? key.slice(0, splitAt) : key;
        const artist = splitAt >= 0 ? key.slice(splitAt + TRACK_SEPARATOR.length) : '';
        return { name: title, artist, count };
      })
      .filter((entry) => entry.name && entry.count > 0)
  ).slice(0, TOP_LIMIT);
}

class PetMemory {
  /**
   * @param {object} [options]
   * @param {string} [options.dir]         userData directory (defaults to cwd)
   * @param {string} [options.fileName]    defaults to pet-memory.json
   * @param {string} [options.displayName] defaults to "Lumi"
   * @param {Function|number} [options.now] injectable clock (ms) or fixed timestamp
   */
  constructor(options) {
    const config = options && typeof options === 'object' ? options : {};
    this.dir = config.dir ? String(config.dir) : process.cwd();
    this.fileName = config.fileName ? String(config.fileName) : 'pet-memory.json';
    this.file = path.join(this.dir, this.fileName);
    this.corruptFile = this.file.replace(/\.json$/i, '') + '.corrupt.json';
    this.displayName = cleanName(config.displayName, 32) || DEFAULT_DISPLAY_NAME;
    this.clock =
      typeof config.now === 'function'
        ? config.now
        : Number.isFinite(config.now)
          ? () => Number(config.now)
          : () => Date.now();
    this._pokeTimes = [];
    this.data = makeDefaults(this._time(), this.displayName);
    this.load();
  }

  _time(now) {
    const used = now === undefined || now === null ? this.clock() : now;
    const value = Number(used);
    return Number.isFinite(value) ? value : Date.now();
  }

  // ------------------------------------------------------------ storage

  _defaults(now) {
    return makeDefaults(this._time(now), this.displayName);
  }

  _normalize(parsed, now) {
    const fallback = this._defaults(now);
    const data = { ...fallback };
    if (typeof parsed.displayName === 'string' && parsed.displayName.trim()) {
      data.displayName = cleanName(parsed.displayName, 32) || fallback.displayName;
    }
    if (isDayKey(parsed.firstSeenDate)) data.firstSeenDate = parsed.firstSeenDate;
    if (isDayKey(parsed.lastOpenDate)) data.lastOpenDate = parsed.lastOpenDate;
    data.seenDays = clamp(nonNegativeInt(parsed.seenDays, 1), 1, 1000000);
    data.lastCloseHour = isValidHour(parsed.lastCloseHour) ? Number(parsed.lastCloseHour) : null;
    data.previousCloseHour = isValidHour(parsed.previousCloseHour) ? Number(parsed.previousCloseHour) : null;
    data.totalListenSec = Math.min(nonNegativeInt(parsed.totalListenSec, 0), 100 * 365 * 24 * 60 * 60);
    data.artistCounts = sanitizeCounts(parsed.artistCounts);
    data.trackCounts = sanitizeCounts(parsed.trackCounts);
    data.pokeCountToday = nonNegativeInt(parsed.pokeCountToday, 0);
    data.focusCompletedTotal = nonNegativeInt(parsed.focusCompletedTotal, 0);
    // Pack A：旧 pet-memory.json 没有这个字段，缺失时平滑升级为 0，绝不因升级清档。
    data.woodenFishCount = Math.min(nonNegativeInt(parsed.woodenFishCount, 0), WOODEN_FISH_MAX);
    data.affinity = clamp(toInt(parsed.affinity, AFFINITY_START), AFFINITY_MIN, AFFINITY_MAX);
    data.version = VERSION;
    this._recomputeTops(data);
    return data;
  }

  _recomputeTops(target) {
    const data = target || this.data;
    data.topArtists = topArtistsFrom(data.artistCounts || {});
    data.topTracks = topTracksFrom(data.trackCounts || {});
    return data;
  }

  load() {
    let raw;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (error) {
      // First run (or an unreadable directory): start from safe defaults.
      this.data = this._defaults();
      this._flush();
      return this.data;
    }

    let parsed = null;
    let broken = false;
    try {
      parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) broken = true;
    } catch {
      broken = true;
    }

    if (broken) {
      this._backupCorrupt();
      this.data = this._defaults();
      this._flush();
      return this.data;
    }

    this.data = this._normalize(parsed);
    // The normalized shape is the source of truth: this also repairs an
    // older / hand-edited file on the next launch.
    this._flush();
    return this.data;
  }

  _backupCorrupt() {
    try {
      fs.copyFileSync(this.file, this.corruptFile);
    } catch {
      /* the corrupt file may be locked; defaults still win */
    }
  }

  _flush() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (error) {
      console.error('[pet-memory] flush failed', error);
    }
  }

  // ------------------------------------------------------------ day / close

  /**
   * Register an app open. Idempotent within the same local day.
   * @param {number} [now]
   */
  onAppOpen(now) {
    const time = this._time(now);
    const today = localDayKey(time);
    const data = this.data;
    let isNewDay = false;

    if (!isDayKey(data.firstSeenDate)) data.firstSeenDate = today;

    const lastOpen = isDayKey(data.lastOpenDate) ? data.lastOpenDate : '';
    if (lastOpen && today > lastOpen) {
      isNewDay = true;
      // Roll yesterday's close hour into the "yesterday" slot before today
      // records its own. Keep lastCloseHour itself so a same-day restart can
      // still surface the same context.
      data.previousCloseHour = isValidHour(data.lastCloseHour) ? Number(data.lastCloseHour) : null;
      data.seenDays = Math.max(1, nonNegativeInt(data.seenDays, 1)) + 1;
      data.pokeCountToday = 0;
      data.lastOpenDate = today;
    } else if (!lastOpen || today > data.lastOpenDate) {
      data.lastOpenDate = today;
    }

    if (data.seenDays < 1) data.seenDays = 1;
    this._recomputeTops();
    this._flush();
    return this.openResult(isNewDay);
  }

  openResult(isNewDay) {
    const data = this.data;
    const topArtist = data.topArtists[0] || null;
    const topTrack = data.topTracks[0] || null;
    return {
      isNewDay: !!isNewDay,
      today: data.lastOpenDate,
      firstSeenDate: data.firstSeenDate,
      seenDays: data.seenDays,
      previousCloseHour: data.previousCloseHour,
      lastCloseHour: data.lastCloseHour,
      closeHour: isValidHour(data.previousCloseHour) ? String(data.previousCloseHour) : '',
      topArtist: topArtist ? topArtist.name : '',
      topTrack: topTrack ? topTrack.name : '',
      topTrackArtist: topTrack ? topTrack.artist : '',
      affinity: data.affinity,
      tier: affinityTier(data.affinity),
      woodenFishCount: data.woodenFishCount,
    };
  }

  /** Record the hour (0-23) at which the app was closed. */
  onAppClose(now) {
    const time = this._time(now);
    const hour = new Date(time).getHours();
    this.data.lastCloseHour = hour;
    this._flush();
    return { lastCloseHour: hour };
  }

  // ------------------------------------------------------------ listening

  /**
   * Accumulate listening time and rank artists / tracks.
   * @param {{seconds?:number,title?:string,artist?:string}} payload
   */
  recordListen(payload) {
    const input = payload && typeof payload === 'object' ? payload : {};
    const seconds = clamp(Number(input.seconds), 0, LISTEN_SESSION_CAP_SEC);
    const safeSeconds = Number.isFinite(seconds) ? Math.round(seconds) : 0;
    const artist = cleanName(input.artist, MAX_ARTIST_LEN);
    const title = cleanName(input.title, MAX_TITLE_LEN);

    if (safeSeconds > 0) {
      this.data.totalListenSec = nonNegativeInt(this.data.totalListenSec, 0) + safeSeconds;
    }
    if (artist) {
      this.data.artistCounts[artist] = nonNegativeInt(this.data.artistCounts[artist], 0) + 1;
    }
    if (title) {
      const key = artist ? title + TRACK_SEPARATOR + artist : title;
      this.data.trackCounts[key] = nonNegativeInt(this.data.trackCounts[key], 0) + 1;
    }
    this._recomputeTops();
    this._flush();
    return {
      totalListenSec: this.data.totalListenSec,
      topArtists: clone(this.data.topArtists),
      topTracks: clone(this.data.topTracks),
    };
  }

  recordFocusCompleted() {
    this.data.focusCompletedTotal = nonNegativeInt(this.data.focusCompletedTotal, 0) + 1;
    this._flush();
    return { focusCompletedTotal: this.data.focusCompletedTotal };
  }

  // ------------------------------------------------------------ affinity

  /**
   * Gentle relationship update.
   *   stroke / head / pet  +2
   *   companion / listen   +1
   *   poke                 +1, but the 6th poke inside 6s costs 1 (floor 20)
   *   overheat             -2 (floor 20)
   * There is no daily decay and no shutdown punishment.
   * @param {{kind?:string}} payload
   * @param {number} [now]
   */
  recordInteraction(payload, now) {
    const input = payload && typeof payload === 'object' ? payload : {};
    const kind = String(input.kind || 'companion').trim().toLowerCase();
    const time = this._time(now);
    const before = this.data.affinity;
    let delta = 0;

    if (kind === 'poke' || kind === 'tap' || kind === 'click') {
      this.data.pokeCountToday = nonNegativeInt(this.data.pokeCountToday, 0) + 1;
      this._pokeTimes = this._pokeTimes.filter((stamp) => time - stamp <= POKE_WINDOW_MS);
      this._pokeTimes.push(time);
      delta = this._pokeTimes.length > POKE_OVERHEAT_COUNT ? -1 : 1;
    } else if (kind === 'wooden_fish' || kind === 'wooden-fish' || kind === 'woodfish') {
      // Pack A：敲一下记一笔功德。计数单独持久化，关系度只温柔 +1 且受 100 封顶。
      this.data.woodenFishCount = Math.min(WOODEN_FISH_MAX, nonNegativeInt(this.data.woodenFishCount, 0) + 1);
      delta = 1;
    } else if (kind === 'overheat') {
      delta = -2;
    } else if (kind === 'listen' || kind === 'companion') {
      delta = 1;
    } else {
      // head / stroke / pet / hug and any friendly unknown input.
      delta = 2;
    }

    if (delta < 0) this.data.affinity = Math.max(POKE_FLOOR, this.data.affinity + delta);
    else this.data.affinity = Math.min(AFFINITY_MAX, this.data.affinity + delta);
    if (this.data.affinity === before && delta < 0) delta = 0;

    this._flush();
    return {
      affinity: this.data.affinity,
      tier: affinityTier(this.data.affinity),
      delta: this.data.affinity - before,
      pokeCountToday: this.data.pokeCountToday,
      woodenFishCount: this.data.woodenFishCount,
    };
  }

  // ------------------------------------------------------------ export

  /** Public, deep-cloned view of the stored contract. */
  snapshot() {
    return clone(this.data);
  }

  summary() {
    const result = this.openResult(false);
    return {
      displayName: this.data.displayName,
      firstSeenDate: this.data.firstSeenDate,
      seenDays: this.data.seenDays,
      totalListenSec: this.data.totalListenSec,
      totalListenMinutes: Math.round(this.data.totalListenSec / 60),
      topArtist: result.topArtist,
      topTrack: result.topTrack,
      lastCloseHour: this.data.lastCloseHour,
      previousCloseHour: this.data.previousCloseHour,
      focusCompletedTotal: this.data.focusCompletedTotal,
      pokeCountToday: this.data.pokeCountToday,
      woodenFishCount: this.data.woodenFishCount,
      affinity: this.data.affinity,
      tier: affinityTier(this.data.affinity),
    };
  }

  /**
   * Readable export. Deliberately contains no machine paths, no IP, no
   * installation ids: only what the pet itself remembers.
   */
  exportJson(now) {
    this._flush();
    const data = this.snapshot();
    const summary = this.summary();
    return {
      format: 'lumi-pet-memory',
      version: VERSION,
      exportedAt: new Date(this._time(now)).toISOString(),
      displayName: data.displayName,
      privacy: {
        storage: 'userData/pet-memory.json',
        localOnly: true,
        network: false,
        telemetry: false,
        contains: ['displayName', 'dates', 'listening totals', 'top artists/tracks', 'wooden-fish taps', 'affinity'],
      },
      summary,
      memory: data,
    };
  }

  /** Wipe everything and rewrite safe defaults in one atomic step. */
  clear(now) {
    this.data = this._defaults(now);
    this._pokeTimes = [];
    try {
      fs.rmSync(this.corruptFile, { force: true });
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(this.file + '.tmp', { force: true });
    } catch {
      /* ignore */
    }
    this._flush();
    return this.snapshot();
  }
}

module.exports = {
  PetMemory,
  VERSION,
  DEFAULT_DISPLAY_NAME,
  TOP_LIMIT,
  AFFINITY_START,
  AFFINITY_MIN,
  AFFINITY_MAX,
  POKE_FLOOR,
  WOODEN_FISH_MAX,
  AFFINITY_TIERS,
  affinityTier,
  localDayKey,
  isDayKey,
  makeDefaults,
  topArtistsFrom,
  topTracksFrom,
};