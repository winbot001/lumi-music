'use strict';

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.LumiColorUtils = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const WHITE = [255, 255, 255];
  const DARK_BG = [25, 28, 32];

  // 默认强调色基于柔和冷蓝灰，#3e6b89 与纯白对比度 5.72:1，悬停 #4a7c9d 仍 >= 4.6:1
  const DEFAULT_THEME = Object.freeze({
    c1: [56, 67, 79],
    c2: [37, 44, 52],
    c3: [23, 25, 29],
    accent: [62, 107, 137],
    accentHover: [74, 124, 157],
    accentBright: [124, 181, 214],
    accentText: [214, 233, 245],
  });

  const DEFAULT_HUE = 204;

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function clampChannel(v) {
    return clamp(Math.round(Number(v) || 0), 0, 255);
  }

  function normalizeRgb(rgb) {
    if (!Array.isArray(rgb) || rgb.length < 3) return DEFAULT_THEME.accent.slice();
    return [clampChannel(rgb[0]), clampChannel(rgb[1]), clampChannel(rgb[2])];
  }

  function srgbToLinear(channel) {
    const c = clamp(channel, 0, 255) / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  // WCAG 2.1 relative luminance in [0, 1]
  function relativeLuminance(rgb) {
    const [r, g, b] = normalizeRgb(rgb);
    return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
  }

  function contrastRatio(rgbA, rgbB) {
    const l1 = relativeLuminance(rgbA);
    const l2 = relativeLuminance(rgbB);
    const bright = Math.max(l1, l2);
    const dark = Math.min(l1, l2);
    return (bright + 0.05) / (dark + 0.05);
  }

  function rgbToHsl(rgb) {
    const [r0, g0, b0] = normalizeRgb(rgb);
    const r = r0 / 255;
    const g = g0 / 255;
    const b = b0 / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;
    if (d !== 0) {
      s = d / (1 - Math.abs(2 * l - 1));
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    return [h, clamp(s, 0, 1), clamp(l, 0, 1)];
  }

  function hslToRgb(hsl) {
    const h = ((Number(hsl[0]) % 360) + 360) % 360;
    const s = clamp(Number(hsl[1]) || 0, 0, 1);
    const l = clamp(Number(hsl[2]) || 0, 0, 1);
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r = 0;
    let g = 0;
    let b = 0;
    if (h < 60) {
      r = c;
      g = x;
    } else if (h < 120) {
      r = x;
      g = c;
    } else if (h < 180) {
      g = c;
      b = x;
    } else if (h < 240) {
      g = x;
      b = c;
    } else if (h < 300) {
      r = x;
      b = c;
    } else {
      r = c;
      b = x;
    }
    return [clampChannel((r + m) * 255), clampChannel((g + m) * 255), clampChannel((b + m) * 255)];
  }

  // 在保持色相与克制饱和度的前提下，二分搜索 HSL 亮度使 WCAG 相对亮度落入 [minY, maxY]。
  function solveHslForLuminance(h, s, targetY) {
    let lo = 0;
    let hi = 1;
    let best = hslToRgb([h, s, 0.4]);
    let bestErr = Infinity;
    for (let i = 0; i < 22; i++) {
      const mid = (lo + hi) / 2;
      const rgb = hslToRgb([h, s, mid]);
      const y = relativeLuminance(rgb);
      const err = Math.abs(y - targetY);
      if (err < bestErr) {
        bestErr = err;
        best = rgb;
      }
      if (y < targetY) lo = mid;
      else hi = mid;
    }
    return best;
  }

  function clampColorLuminance(rgb, options) {
    const opts = options || {};
    const minY = typeof opts.minY === 'number' ? opts.minY : 0.085;
    const maxY = typeof opts.maxY === 'number' ? opts.maxY : 0.165;
    const minSat = typeof opts.minSat === 'number' ? opts.minSat : 0.18;
    const maxSat = typeof opts.maxSat === 'number' ? opts.maxSat : 0.68;
    const neutralSat = typeof opts.neutralSat === 'number' ? opts.neutralSat : 0.2;

    const [rawH, rawS, rawL] = rgbToHsl(rgb);
    const isNeutral = rawS < 0.07;
    const h = isNeutral ? DEFAULT_HUE : rawH;
    const s = isNeutral ? neutralSat : clamp(rawS, minSat, maxSat);

    const candidate = hslToRgb([h, s, rawL]);
    const y = relativeLuminance(candidate);
    if (y >= minY && y <= maxY) return candidate;
    const targetY = clamp(y, minY, maxY);
    return solveHslForLuminance(h, s, targetY);
  }

  function ensureWhiteContrast(rgb, minContrast) {
    const target = typeof minContrast === 'number' ? minContrast : 4.5;
    if (contrastRatio(rgb, WHITE) >= target) return normalizeRgb(rgb);
    const maxY = Math.max(0.02, 1.05 / target - 0.05 - 0.006);
    const [h, s] = rgbToHsl(rgb);
    return solveHslForLuminance(h, s, maxY);
  }

  function deriveThemeFromRgb(primaryRgb, secondaryRgb, darkRgb) {
    const primary = normalizeRgb(primaryRgb);
    const secondary = normalizeRgb(secondaryRgb || primary);
    const dark = normalizeRgb(darkRgb || secondary);

    // 主按钮底色：对比纯白 >= 4.6:1，同时不暗到融入 #191c20 (minY=0.085)
    const accent = ensureWhiteContrast(
      clampColorLuminance(primary, { minY: 0.085, maxY: 0.158, minSat: 0.22, maxSat: 0.64, neutralSat: 0.22 }),
      4.6
    );
    const accentY = relativeLuminance(accent);
    const [ah, as] = rgbToHsl(accent);
    // 悬停态略微提亮，但依然严格满足 >= 4.5:1 白字对比度
    const hoverTargetY = Math.min(0.174, Math.max(0.105, accentY + 0.024));
    const accentHover = ensureWhiteContrast(solveHslForLuminance(ah, clamp(as, 0.2, 0.66), hoverTargetY), 4.5);

    // 深底高可读亮色（用于图标、光晕、焦点描边、模式指示）
    const accentBright = clampColorLuminance(primary, {
      minY: 0.36,
      maxY: 0.56,
      minSat: 0.3,
      maxSat: 0.72,
      neutralSat: 0.28,
    });
    const accentText = clampColorLuminance(primary, {
      minY: 0.68,
      maxY: 0.82,
      minSat: 0.14,
      maxSat: 0.42,
      neutralSat: 0.16,
    });

    // 环境氛围色保持沉稳，避免亮色封面把深色背景冲灰
    const c1 = clampColorLuminance(primary, { minY: 0.06, maxY: 0.2, minSat: 0.16, maxSat: 0.58, neutralSat: 0.16 });
    const c2 = clampColorLuminance(secondary, { minY: 0.03, maxY: 0.13, minSat: 0.14, maxSat: 0.52, neutralSat: 0.14 });
    const c3 = clampColorLuminance(dark, { minY: 0.014, maxY: 0.055, minSat: 0.1, maxSat: 0.44, neutralSat: 0.12 });

    return { c1, c2, c3, accent, accentHover, accentBright, accentText };
  }

  function deriveThemeFromPixels(rgbaData) {
    if (!rgbaData || rgbaData.length < 4) return cloneTheme(DEFAULT_THEME);
    const buckets = [
      { w: 0, r: 0, g: 0, b: 0 }, // 饱和主色
      { w: 0, r: 0, g: 0, b: 0 }, // 高亮色
      { w: 0, r: 0, g: 0, b: 0 }, // 暗部色
    ];
    let totalW = 0;
    let totalR = 0;
    let totalG = 0;
    let totalB = 0;

    for (let i = 0; i + 3 < rgbaData.length; i += 4) {
      const a = rgbaData[i + 3];
      if (a < 24) continue;
      const r = rgbaData[i];
      const g = rgbaData[i + 1];
      const b = rgbaData[i + 2];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const sat = max === 0 ? 0 : (max - min) / max;
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      const score = sat * 1.7 + (1 - Math.abs(lum - 0.5)) * 0.5;
      const idx = lum < 0.34 ? 2 : lum > 0.72 ? 1 : score > 0.7 ? 0 : 2;
      const weight = 0.35 + score;
      const bucket = buckets[idx];
      bucket.w += weight;
      bucket.r += r * weight;
      bucket.g += g * weight;
      bucket.b += b * weight;

      totalW += 1;
      totalR += r;
      totalG += g;
      totalB += b;
    }

    if (totalW === 0) return cloneTheme(DEFAULT_THEME);

    const avg = [totalR / totalW, totalG / totalW, totalB / totalW];
    const avgOf = (b) => (b.w > 0 ? [b.r / b.w, b.g / b.w, b.b / b.w] : null);
    const vibrant = avgOf(buckets[0]);
    const bright = avgOf(buckets[1]);
    const deep = avgOf(buckets[2]);

    const primary = vibrant || bright || deep || avg;
    const secondary = bright && bright !== primary ? bright : deep || avg;
    const dark = deep || secondary;

    return deriveThemeFromRgb(primary, secondary, dark);
  }

  function cloneTheme(theme) {
    return {
      c1: theme.c1.slice(),
      c2: theme.c2.slice(),
      c3: theme.c3.slice(),
      accent: theme.accent.slice(),
      accentHover: theme.accentHover.slice(),
      accentBright: theme.accentBright.slice(),
      accentText: theme.accentText.slice(),
    };
  }

  function rgbString(rgb) {
    const [r, g, b] = normalizeRgb(rgb);
    return `rgb(${r}, ${g}, ${b})`;
  }

  function toCssVars(theme) {
    const t = theme || DEFAULT_THEME;
    return {
      '--c1': rgbString(t.c1),
      '--c2': rgbString(t.c2),
      '--c3': rgbString(t.c3),
      '--accent': rgbString(t.accent),
      '--accent-hover': rgbString(t.accentHover),
      '--accent-bright': rgbString(t.accentBright),
      '--accent-text': rgbString(t.accentText),
    };
  }

  return {
    WHITE,
    DARK_BG,
    DEFAULT_THEME,
    relativeLuminance,
    contrastRatio,
    rgbToHsl,
    hslToRgb,
    clampColorLuminance,
    deriveThemeFromRgb,
    deriveThemeFromPixels,
    rgbString,
    toCssVars,
  };
});
