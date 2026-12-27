'use strict';

/**
 * Shared text repair for audio metadata.
 *
 * Tags written by older Windows software are often decoded byte-by-byte as
 * Latin-1. Characters such as TM, the ellipsis and smart quotes therefore
 * survive as Windows-1252 symbols instead of the original UTF-8/GB18030 bytes.
 * This module is used by both Electron's main process and the renderer.
 */
(function exposeTextRepair(root, factory) {
  const api = factory();

  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object' && typeof window !== 'undefined') {
    Object.defineProperty(root, 'LumiTextRepair', {
      value: api,
      configurable: false,
      enumerable: false,
      writable: false,
    });
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function createTextRepair() {
  const Decoder = typeof TextDecoder === 'function' ? TextDecoder : null;

  function makeDecoder(encoding) {
    if (!Decoder) return null;
    try {
      return new Decoder(encoding, { fatal: true });
    } catch {
      return null;
    }
  }

  const utf8Decoder = makeDecoder('utf-8');
  const gb18030Decoder = makeDecoder('gb18030');

  // Bytes 0x80-0x9F differ from Latin-1 in Windows-1252. Older media tools
  // commonly expose these as visible symbols, so both directions are needed.
  const cp1252Bytes = new Map([
    [0x20ac, 0x80],
    [0x201a, 0x82],
    [0x0192, 0x83],
    [0x201e, 0x84],
    [0x2026, 0x85],
    [0x2020, 0x86],
    [0x2021, 0x87],
    [0x02c6, 0x88],
    [0x2030, 0x89],
    [0x0160, 0x8a],
    [0x2039, 0x8b],
    [0x0152, 0x8c],
    [0x017d, 0x8e],
    [0x2018, 0x91],
    [0x2019, 0x92],
    [0x201c, 0x93],
    [0x201d, 0x94],
    [0x2022, 0x95],
    [0x2013, 0x96],
    [0x2014, 0x97],
    [0x02dc, 0x98],
    [0x2122, 0x99],
    [0x0161, 0x9a],
    [0x203a, 0x9b],
    [0x0153, 0x9c],
    [0x017e, 0x9e],
    [0x0178, 0x9f],
  ]);

  const cp1252Chars = new Map(Array.from(cp1252Bytes, ([charCode, byte]) => [byte, charCode]));

  function toLegacyBytes(text) {
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      const special = cp1252Bytes.get(code);
      if (special !== undefined) {
        bytes[i] = special;
      } else if (code <= 0xff) {
        bytes[i] = code;
      } else {
        return null;
      }
    }
    return bytes;
  }

  function decodeCp1252(bytes) {
    let text = '';
    for (const byte of bytes) {
      const code = cp1252Chars.get(byte);
      text += String.fromCharCode(code === undefined ? byte : code);
    }
    return text;
  }

  function decodeStrict(decoder, bytes) {
    if (!decoder) return null;
    try {
      return decoder.decode(bytes);
    } catch {
      return null;
    }
  }

  function isCjk(text) {
    return /[\u3400-\u9fff\uf900-\ufaff]/.test(text);
  }

  function cjkCount(text) {
    const matches = text.match(/[\u3400-\u9fff\uf900-\ufaff]/g);
    return matches ? matches.length : 0;
  }

  function looksLikeUtf8Mojibake(text) {
    return /[ÃÂâð]/.test(text);
  }

  function looksLikeGbMojibake(text) {
    // GB18030 can decode many arbitrary byte pairs into plausible-looking
    // Chinese characters. Only auto-repair strings containing fragments that
    // are characteristic of GB text mistakenly decoded as Windows-1252.
    return /(?:ÖÐ|ÎÄ|Äã|µÄ|ÊÇ|¸è|Òô|ÀÖ|ÃÇ|Õâ|ÔÚ|ÓÐ|ÎÒ|¾Í|²»|Ò»|Ëü|ºÃ|Ê±|Çé|ÐÄ|Ã÷|³Ç|¹â|Ò¹)/.test(
      text
    );
  }

  function looksLikeUnrecoverableMojibake(text) {
    const chars = Array.from(String(text || ''));
    if (!chars.length) return false;

    let suspicious = 0;
    for (const char of chars) {
      const code = char.codePointAt(0);
      const control = code < 0x20 && char !== '\t' && char !== '\n' && char !== '\r';
      if (code === 0xfffd || control || (code >= 0x80 && code <= 0xff)) suspicious += 1;
    }

    // A few accented Latin letters are normal (Björk, Déjeuner). Dense runs of
    // Latin-1 symbols are characteristic of tags decoded with the wrong code page.
    return suspicious >= 3 && suspicious / chars.length >= 0.55;
  }

  /**
   * Repair text that has already been decoded as one character per tag byte.
   * A repair is committed only when a strict decode yields a convincing result.
   */
  function repairText(value) {
    const text = String(value == null ? '' : value);
    if (!text) return text;

    const bytes = toLegacyBytes(text);
    if (!bytes) return text;

    const utf8 = decodeStrict(utf8Decoder, bytes);
    if (utf8 !== null && utf8 !== text) {
      if (cjkCount(utf8) >= 2 || looksLikeUtf8Mojibake(text)) return utf8;
    }

    const gbText = decodeStrict(gb18030Decoder, bytes);
    if (gbText === null || gbText === text) return text;

    const chinese = cjkCount(gbText);
    if (chinese >= 2 && looksLikeGbMojibake(text)) return gbText;
    if (chinese === 1 && text.length === 2 && gbText.length === 1) return gbText;
    return text;
  }

  /**
   * Decode raw legacy tag bytes. UTF-8 and Chinese legacy encodings are tried
   * first, with Windows-1252 as the safe fallback for ordinary Latin metadata.
   */
  function decodeLegacyText(buffer) {
    if (!buffer || buffer.length === 0) return '';

    const bytes =
      buffer instanceof Uint8Array
        ? buffer
        : new Uint8Array(buffer.buffer, buffer.byteOffset || 0, buffer.byteLength);
    if (!bytes.some((byte) => byte >= 0x80)) {
      return Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
    }

    const utf8 = decodeStrict(utf8Decoder, bytes);
    if (utf8 !== null) return utf8;

    const gbText = decodeStrict(gb18030Decoder, bytes);
    if (gbText !== null) {
      const chinese = cjkCount(gbText);
      const meaningfulLength = Array.from(gbText).length;
      if (chinese >= 2 || (chinese === 1 && meaningfulLength === 1)) return gbText;
    }

    return decodeCp1252(bytes);
  }

  function fallbackFilename(track) {
    if (!track || typeof track.path !== 'string') return '';
    const name = track.path.split(/[\\/]/).pop() || '';
    const dot = name.lastIndexOf('.');
    return repairText(dot > 0 ? name.slice(0, dot) : name);
  }

  function repairTrack(track) {
    if (!track || typeof track !== 'object') return track;

    let repaired = track;
    const patch = (field, value) => {
      if (track[field] === value) return;
      if (repaired === track) repaired = { ...track };
      repaired[field] = value;
    };

    let album = typeof track.album === 'string' ? repairText(track.album) : track.album;
    if (typeof album === 'string' && looksLikeUnrecoverableMojibake(album)) album = '';
    if (typeof album === 'string') patch('album', album);

    let title = typeof track.title === 'string' ? repairText(track.title).trim() : '';
    if (looksLikeUnrecoverableMojibake(title)) title = '';
    if (!title) {
      const filename = fallbackFilename(track);
      title = filename && !looksLikeUnrecoverableMojibake(filename) ? filename : '未命名歌曲';
    }
    patch('title', title);

    let artist = typeof track.artist === 'string' ? repairText(track.artist).trim() : '';
    if (!artist || looksLikeUnrecoverableMojibake(artist)) artist = '未知艺术家';
    patch('artist', artist);

    return repaired;
  }

  function repairTracks(tracks) {
    return Array.isArray(tracks) ? tracks.map(repairTrack) : [];
  }

  return Object.freeze({ repairText, decodeLegacyText, repairTrack, repairTracks });
});
