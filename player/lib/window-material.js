'use strict';
const { wantsNative } = require('../renderer/material-theme');

// BrowserWindow.setBackgroundMaterial exists in Electron 37 and is supported
// on Windows 11 22H2+ (build 22621). A successful call is an OS request, not
// proof the compositor actually produced transparent desktop pixels.
function supportsAcrylic(platform, release, window) {
  const build = Number(String(release || '').split('.')[2]);
  return platform === 'win32' && Number.isFinite(build) && build >= 22621 &&
    window && typeof window.setBackgroundMaterial === 'function' && typeof window.setBackgroundColor === 'function';
}

function applyWindowMaterial(window, mode, platform, release) {
  const supported = !!supportsAcrylic(platform, release, window);
  const requested = wantsNative(mode);
  const reset = () => {
    try { if (supported) window.setBackgroundMaterial('none'); } catch {}
    try { window?.setBackgroundColor?.('#0d0c12'); } catch {}
  };
  if (!requested || !supported) {
    reset();
    return { material: 'none', nativeRequested: false, supported };
  }
  try {
    window.setBackgroundMaterial('acrylic');
    window.setBackgroundColor('#00000000');
    return { material: 'acrylic', nativeRequested: true, supported };
  } catch {
    reset();
    return { material: 'none', nativeRequested: false, supported };
  }
}

module.exports = { supportsAcrylic, applyWindowMaterial };
