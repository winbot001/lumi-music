'use strict';
(function initProductForms(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LumiProductForms = api;
})(typeof globalThis === 'object' ? globalThis : this, function buildProductForms() {
  const WORKBENCH_TABS = ['library','liked','online'];
  const TAB_SET = new Set(WORKBENCH_TABS);
  function initialize(tab, lastWorkbenchTab) {
    return {
      desktopForm: TAB_SET.has(tab) ? 'workbench' : 'space',
      workbenchTab: TAB_SET.has(tab) ? tab : TAB_SET.has(lastWorkbenchTab) ? lastWorkbenchTab : 'library',
      companion: false,
    };
  }
  function onTab(state, tab) {
    const current = state || initialize();
    if (TAB_SET.has(tab)) return { ...current, desktopForm: 'workbench', workbenchTab: tab };
    if (tab === 'now') return { ...current, desktopForm: 'space' };
    return { ...current }; // settings preserves desktop context
  }
  function onWindowMode(state, windowMode) {
    return { ...(state || initialize()), companion: windowMode === 'mini' };
  }
  function active(state) {
    const current = state || initialize();
    return current.companion ? 'companion' : current.desktopForm === 'workbench' ? 'workbench' : 'space';
  }
  function destination(state, form) {
    if (form === 'space') return { type: 'tab', tab: 'now' };
    if (form === 'workbench') return { type: 'tab', tab: TAB_SET.has(state?.workbenchTab) ? state.workbenchTab : 'library' };
    if (form === 'companion') return { type: 'window', mode: 'mini' };
    return null;
  }
  // Keep the virtual grid dense for large libraries; balance the two rows of
  // small collections (e.g. six albums at five-column width) without letting
  // one or two covers expand across the whole window.
  function balancedGridColumns(width, minCard, gap, total) {
    const max = Math.max(1, Math.floor((width + gap) / (minCard + gap)));
    if (max < 3 || total <= max || total > max * 2) return max;
    // Prefer one fewer column when the final row would be sparse; preserving density matters in the workbench.
    const balanced = total - max < Math.ceil(max / 2) ? Math.max(Math.ceil(total / 2), max - 1) : max;
    const card = (width - (balanced - 1) * gap) / balanced;
    return card <= 320 ? balanced : max;
  }
  return Object.freeze({ initialize, onTab, onWindowMode, active, destination, balancedGridColumns });
});
