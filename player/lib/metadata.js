'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { decodeLegacyText, repairText } = require('./text-repair');

const TAG_READ_LIMIT = 12 * 1024 * 1024; // 封面可能很大，读前 12MB

function decodeText(buf, encoding) {
  if (!buf || buf.length === 0) return '';
  try {
    if (encoding === 1) {
      // UTF-16 with BOM
      if (buf[0] === 0xff && buf[1] === 0xfe) return buf.slice(2).toString('utf16le');
      if (buf[0] === 0xfe && buf[1] === 0xff) {
        const swapped = Buffer.from(buf.slice(2));
        swapped.swap16();
        return swapped.toString('utf16le');
      }
      return buf.toString('utf16le');
    }
    if (encoding === 2) {
      const swapped = Buffer.from(buf);
      if (swapped.length % 2 === 1) return swapped.toString('utf16le');
      swapped.swap16();
      return swapped.toString('utf16le');
    }
    if (encoding === 3) return buf.toString('utf8');
    return decodeLegacyText(buf);
  } catch {
    return '';
  }
}

function tidy(str) {
  if (!str) return '';
  // 去掉 BOM、控制字符、结尾空字符
  return String(str)
    .replace(/^\uFEFF/, '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
}

function readSyncSafe(buf) {
  return (buf[0] & 0x7f) * 0x200000 + (buf[1] & 0x7f) * 0x4000 + (buf[2] & 0x7f) * 0x80 + (buf[3] & 0x7f);
}

function parseId3v2(buf) {
  const out = {};
  if (buf.length < 10 || buf.toString('latin1', 0, 3) !== 'ID3') return out;
  const version = buf[3];
  const flags = buf[5];
  const size = readSyncSafe(buf.slice(6, 10));
  const end = Math.min(buf.length, 10 + size);
  let pos = 10;

  if (flags & 0x40) {
    // 扩展头
    if (version === 4) {
      const extSize = readSyncSafe(buf.slice(pos, pos + 4));
      pos += extSize;
    } else {
      const extSize = buf.readUInt32BE(pos);
      pos += 4 + extSize;
    }
  }

  while (pos + 10 <= end) {
    const id = buf.toString('latin1', pos, pos + 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    let frameSize = version === 4 ? readSyncSafe(buf.slice(pos + 4, pos + 8)) : buf.readUInt32BE(pos + 4);
    if (frameSize <= 0 || frameSize > end) break;
    const body = buf.slice(pos + 10, pos + 10 + frameSize);
    pos += 10 + frameSize;

    if (id === 'APIC' && !out.picture) {
      try {
        const enc = body[0];
        let p = 1;
        let mimeEnd = body.indexOf(0, p);
        if (mimeEnd < 0) mimeEnd = p;
        const mime = body.toString('latin1', p, mimeEnd) || 'image/jpeg';
        p = mimeEnd + 1;
        const picType = body[p];
        p += 1;
        // 描述字段：按编码结束
        if (enc === 1 || enc === 2) {
          while (p + 1 < body.length && !(body[p] === 0 && body[p + 1] === 0)) p += 2;
          p += 2;
        } else {
          while (p < body.length && body[p] !== 0) p += 1;
          p += 1;
        }
        const data = body.slice(p);
        if (data.length > 200) {
          out.picture = { mime: mime.toLowerCase(), data, type: picType };
        }
      } catch {
        // 忽略单帧错误
      }
      continue;
    }

    if (id[0] === 'T') {
      const enc = body[0];
      const text = tidy(decodeText(body.slice(1), enc).replace(/\u0000/g, '/'));
      const first = text.split('/').filter(Boolean)[0] || '';
      if (id === 'TIT2' && first) out.title = first;
      else if (id === 'TPE1' && first) out.artist = first;
      else if (id === 'TPE2' && !out.albumArtist && first) out.albumArtist = first;
      else if (id === 'TALB' && first) out.album = first;
      else if ((id === 'TYER' || id === 'TDRC') && first) out.year = first.slice(0, 4);
      else if (id === 'TRCK' && first) out.track = first;
    }
  }
  return out;
}

function parseId3v1(buf) {
  const out = {};
  if (buf.length < 128) return out;
  const tail = buf.slice(buf.length - 128);
  if (tail.toString('latin1', 0, 3) !== 'TAG') return out;
  const legacy = (field) => {
    const end = field.indexOf(0);
    return tidy(decodeLegacyText(end >= 0 ? field.slice(0, end) : field));
  };
  out.title = legacy(tail.slice(3, 33));
  out.artist = legacy(tail.slice(33, 63));
  out.album = legacy(tail.slice(63, 93));
  const year = legacy(tail.slice(93, 97));
  if (year) out.year = year;
  return out;
}

function parseFlac(buf) {
  const out = {};
  if (buf.toString('latin1', 0, 4) !== 'fLaC') return out;
  let pos = 4;
  while (pos + 4 <= buf.length) {
    const header = buf[pos];
    const last = (header & 0x80) !== 0;
    const type = header & 0x7f;
    const len = buf.readUIntBE(pos + 1, 3);
    const body = buf.slice(pos + 4, pos + 4 + len);
    pos += 4 + len;

    if (type === 4 && !out.title) {
      // Vorbis comment
      try {
        let p = 0;
        const vendorLen = body.readUInt32LE(p);
        p += 4 + vendorLen;
        const count = body.readUInt32LE(p);
        p += 4;
        for (let i = 0; i < count && p + 4 <= body.length; i++) {
          const l = body.readUInt32LE(p);
          p += 4;
          const entry = body.toString('utf8', p, p + l);
          p += l;
          const eq = entry.indexOf('=');
          if (eq < 0) continue;
          const key = entry.slice(0, eq).toUpperCase();
          const val = tidy(entry.slice(eq + 1));
          if (key === 'TITLE') out.title = val;
          else if (key === 'ARTIST') out.artist = val;
          else if (key === 'ALBUM') out.album = val;
          else if (key === 'DATE') out.year = val.slice(0, 4);
        }
      } catch {
        // ignore
      }
    }

    if (type === 6 && !out.picture) {
      try {
        let p = 0;
        const picType = body.readUInt32BE(p);
        p += 4;
        const mimeLen = body.readUInt32BE(p);
        p += 4;
        const mime = body.toString('latin1', p, p + mimeLen);
        p += mimeLen;
        const descLen = body.readUInt32BE(p);
        p += 4 + descLen;
        const w = body.readUInt32BE(p) + body.readUInt32BE(p + 4) + body.readUInt32BE(p + 8) + body.readUInt32BE(p + 12);
        p += 16;
        const data = body.slice(p);
        if (data.length > 200) out.picture = { mime: (mime || 'image/jpeg').toLowerCase(), data, type: picType };
      } catch {
        // ignore
      }
    }

    if (last) break;
  }
  return out;
}

const NOISE = /(\(\s*(official|lyric|lyrics|mv|m\/v|audio|hq|hd|remaster(ed)?)[^)]*\)|\[[^\]]*\]|【[^】]*】)/gi;

function fromFilename(filePath) {
  const base = path.basename(filePath, path.extname(filePath));
  const cleaned = base.replace(/_/g, ' ').replace(/\s{2,}/g, ' ').trim();
  let artist = '';
  let title = cleaned;
  const m = cleaned.match(/^(.{1,60}?)\s*[-–—]\s*(.{1,120})$/);
  if (m) {
    artist = m[1].trim();
    title = m[2].trim();
  }
  // 01. 歌名 / 01 歌名
  title = title.replace(/^\d{1,3}[\s._-]+/, '').trim() || title;
  const noNoise = title.replace(NOISE, '').trim();
  if (noNoise) title = noNoise;
  return { title: title || base, artist };
}

/**
 * 读取音乐文件的基础元信息（标题/歌手/专辑/年份/内嵌封面）。
 * 无法解析时用文件名兜底，保证任何音频都能进资料库。
 */
/**
 * 把一块已读入的标签区数据解析成元信息。
 * 读文件的部分被抽出来，好让同步 / 异步两条路径共用同一套解析逻辑。
 */
function parseTagsFromBuffer(buf, filePath) {
  const result = { title: '', artist: '', album: '', year: '', cover: null, picture: null, source: 'unknown' };
  try {
    let tags = {};
    if (buf.toString('latin1', 0, 3) === 'ID3') {
      tags = parseId3v2(buf);
      result.source = 'id3';
    } else if (buf.toString('latin1', 0, 4) === 'fLaC') {
      tags = parseFlac(buf);
      result.source = 'flac';
    } else {
      tags = parseId3v1(buf);
      if (tags.title) result.source = 'id3v1';
    }

    const fallback = fromFilename(filePath);
    result.title = repairText(tags.title || fallback.title);
    result.artist = repairText(tags.artist || fallback.artist || '未知艺术家');
    result.album = repairText(tags.album || '');
    result.year = (tags.year || '').slice(0, 4);
    if (tags.picture) {
      result.picture = tags.picture;
      result.cover = tags.picture.mime;
    }
  } catch (err) {
    const fallback = fromFilename(filePath);
    result.title = repairText(fallback.title);
    result.artist = repairText(fallback.artist || '未知艺术家');
  }
  if (!result.album) {
    const dir = path.basename(path.dirname(filePath));
    if (dir && dir !== 'Music' && dir !== os.homedir()) result.album = repairText(dir);
  }
  if (!result.title) result.title = repairText(path.basename(filePath, path.extname(filePath)));
  return result;
}

/** 同步读取（保留给测试与一次性场景）。 */
function readTrackMeta(filePath) {
  try {
    const stat = fs.statSync(filePath);
    const readSize = Math.min(stat.size, TAG_READ_LIMIT);
    const fd = fs.openSync(filePath, 'r');
    const tmp = Buffer.alloc(readSize);
    fs.readSync(fd, tmp, 0, readSize, 0);
    fs.closeSync(fd);
    return parseTagsFromBuffer(tmp, filePath);
  } catch {
    return parseTagsFromBuffer(Buffer.alloc(0), filePath);
  }
}

/**
 * 异步读取：批量导入时不会阻塞主进程事件循环（桌宠动画、窗口拖动不再卡住）。
 */
async function readTrackMetaAsync(filePath) {
  try {
    const stat = await fsp.stat(filePath);
    const readSize = Math.min(stat.size, TAG_READ_LIMIT);
    const handle = await fsp.open(filePath, 'r');
    try {
      const tmp = Buffer.alloc(readSize);
      await handle.read(tmp, 0, readSize, 0);
      // 顺手把文件大小带回去，省掉主进程里再一次 stat。
      return { ...parseTagsFromBuffer(tmp, filePath), size: stat.size };
    } finally {
      await handle.close();
    }
  } catch {
    return parseTagsFromBuffer(Buffer.alloc(0), filePath);
  }
}

module.exports = { readTrackMeta, readTrackMetaAsync, fromFilename, decodeLegacyText, repairText };
