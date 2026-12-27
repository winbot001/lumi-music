'use strict';

(function initMaterialTheme(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LumiMaterialTheme = api;
})(typeof globalThis === 'object' ? globalThis : this, function buildTheme() {
  const PRESETS = Object.freeze({
    classic: Object.freeze({ mode: 'classic', label: '经典', opacity: 48, blur: 18, edge: 12, cover: 1, wash: 0.84 }),
    crystal: Object.freeze({ mode: 'crystal', label: '水晶玻璃', opacity: 25, blur: 32, edge: 30, cover: 0.26, wash: 0.47 }),
    aurora: Object.freeze({ mode: 'aurora', label: '流光玻璃', opacity: 34, blur: 24, edge: 22, cover: 0.96, wash: 0.56 }),
    midnight: Object.freeze({ mode: 'midnight', label: '暗夜玻璃', opacity: 65, blur: 16, edge: 13, cover: 0.24, wash: 0.85 }),
  });
  const DEFAULT = 'aurora';
  function modeOf(value) {
    return typeof value === 'string' && Object.hasOwn(PRESETS, value) ? value : DEFAULT;
  }
  function bounded(value, fallback, min, max) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, Math.round(value)));
  }
  function normalize(value) {
    const data = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const preset = PRESETS[modeOf(data.mode)];
    return {
      mode: preset.mode,
      opacity: bounded(data.opacity, preset.opacity, 20, 80),
      blur: bounded(data.blur, preset.blur, 0, 40),
      edge: bounded(data.edge, preset.edge, 8, 45),
    };
  }
  function select(mode) { return normalize({ mode }); }
  function tokens(value) {
    const v = normalize(value), p = PRESETS[v.mode];
    const n = v.opacity / 100, edge = v.edge / 100;
    const alpha = (v) => Number(Math.min(1, Math.max(0, v)).toFixed(2));
    return {
      '--material-pane-alpha': String(alpha(n)),
      '--material-dock-alpha': String(alpha(Math.max(v.mode === 'classic' ? 0.5 : 0.55, n + 0.3))),
      '--material-drawer-alpha': String(alpha(Math.max(0.82, n + 0.4))),
      '--material-border-alpha': String(alpha(edge)),
      '--material-blur': v.blur + 'px',
      '--material-cover-opacity': String(p.cover),
      '--material-wash-alpha': String(p.wash),
    };
  }
  // Only a confirmed native mode response can remove the opaque base layer.
  function wantsNative(mode) { return mode === 'crystal'; }
  return Object.freeze({ PRESETS, DEFAULT, modeOf, normalize, select, tokens, wantsNative });
});
