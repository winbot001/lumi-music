'use strict';

const { app, desktopCapturer, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

app.whenReady().then(async () => {
  const primary = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: {
      width: Math.round(primary.bounds.width * primary.scaleFactor),
      height: Math.round(primary.bounds.height * primary.scaleFactor),
    },
  });
  const source = sources.find((item) => item.display_id === String(primary.id)) || sources[0];
  if (!source) throw new Error('No desktop source found');

  const output = path.resolve('assets/preview/desktop-electron-capture.png');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, source.thumbnail.toPNG());
  console.log(output);
  app.quit();
});
