'use strict';

// SPDX-License-Identifier: MIT
// The existing audio graph supplies FFT bins even with the player hidden.
(function (root) {
  const edges = [30, 150, 450, 1350, 4000, 16000];
  function levels(data, sampleRate) {
    const bands = [0, 0, 0, 0, 0];
    if (!data?.length || !Number.isFinite(sampleRate) || sampleRate <= 0) return bands;
    const binWidth = sampleRate / (2 * data.length);
    for (let band = 0; band < 5; band++) {
      const low = Math.max(1, Math.ceil(edges[band] / binWidth));
      const high = Math.min(data.length, Math.ceil(edges[band + 1] / binWidth));
      if (high <= low) continue;
      let squares = 0, peak = 0;
      for (let i = low; i < high; i++) {
        squares += data[i] * data[i];
        peak = Math.max(peak, data[i]);
      }
      bands[band] = (0.75 * Math.sqrt(squares / (high - low)) + 0.25 * peak) / 255;
    }
    return bands;
  }

  if (typeof module === 'object' && module.exports) module.exports = levels;
  else root.LumiIslandLevels = levels;
})(globalThis);
