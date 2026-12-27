#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const [, , urlSuffix = '/pet.html', output = 'assets/preview/pet-cdp-current.png'] = process.argv;

async function main() {
  const targets = await (await fetch('http://127.0.0.1:9222/json')).json();
  const target = targets.find((entry) => entry.url.endsWith(urlSuffix));
  if (!target) throw new Error(`No DevTools target ending with ${urlSuffix}`);

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const resolve = pending.get(message.id);
    if (!resolve) return;
    pending.delete(message.id);
    resolve(message);
  });

  function send(method, params = {}) {
    return new Promise((resolve) => {
      const id = ++nextId;
      pending.set(id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  await send('Page.enable');
  await send('Runtime.enable');
  const details = await send('Runtime.evaluate', {
    expression: `(() => {
      const body = document.body;
      const scene = document.querySelector('.scene');
      const svg = document.getElementById('petSvg');
      const rect = svg && svg.getBoundingClientRect();
      const hit = rect && document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return {
        title: document.title,
        bodyClass: body.className,
        bodyBackground: getComputedStyle(body).backgroundColor,
        viewport: [innerWidth, innerHeight],
        dpr: devicePixelRatio,
        scene: scene && scene.getBoundingClientRect().toJSON(),
        svg: rect && rect.toJSON(),
        visibility: svg && getComputedStyle(svg).visibility,
        opacity: svg && getComputedStyle(svg).opacity,
        centerHit: hit && { tag: hit.tagName, id: hit.id, className: hit.getAttribute('class') },
      };
    })()`,
    returnByValue: true,
  });
  console.log(JSON.stringify(details.result.result.value, null, 2));

  const shot = await send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    captureBeyondViewport: false,
  });
  const outputPath = path.resolve(output);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, Buffer.from(shot.result.data, 'base64'));
  console.log(outputPath);
  socket.close();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
