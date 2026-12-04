#!/usr/bin/env node
'use strict';

const CDP_URL = 'http://127.0.0.1:9222';
const DOUBLE_GAP = 420;

async function connect(urlSuffix) {
  const targets = await (await fetch(`${CDP_URL}/json`)).json();
  const target = targets.find((entry) => entry.url.endsWith(urlSuffix));
  if (!target) throw new Error(`No DevTools target ending with ${urlSuffix}`);

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  const errors = [];
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') {
      errors.push(message.params.exceptionDetails.text || 'Runtime exception');
    }
    const resolve = pending.get(message.id);
    if (!resolve) return;
    pending.delete(message.id);
    resolve(message);
  });

  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++nextId;
      pending.set(id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });

  const evaluate = async (expression) => {
    const response = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    const details = response.result && response.result.exceptionDetails;
    if (details) {
      throw new Error(details.exception?.description || details.text || 'Evaluation failed');
    }
    return response.result.result.value;
  };

  await send('Runtime.enable');
  return { socket, send, evaluate, errors };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function centre(pet) {
  return pet.evaluate(`(() => {
    const rect = document.getElementById('petSvg').getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
}

async function mouseClick(pet, point, count) {
  await pet.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: point.x,
    y: point.y,
    button: 'left',
    buttons: 1,
    clickCount: count,
  });
  await pet.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: point.x,
    y: point.y,
    button: 'left',
    buttons: 0,
    clickCount: count,
  });
}

async function petStatus(pet) {
  return pet.evaluate(`({
    status: document.getElementById('statusText').textContent,
    bubble: document.getElementById('bubble').textContent.trim().replace(/\\s+/g, ' '),
    bodyClass: document.body.className,
    background: getComputedStyle(document.body).backgroundColor,
    scene: document.getElementById('scene').getBoundingClientRect().toJSON(),
    pet: document.getElementById('petSvg').getBoundingClientRect().toJSON()
  })`);
}

async function main() {
  const pet = await connect('/pet.html');
  const player = await connect('/index.html');
  const result = {};

  await pet.evaluate('location.reload(); true');
  await wait(650);
  let point = await centre(pet);
  await mouseClick(pet, point, 1);
  await wait(650);
  result.singleClick = await petStatus(pet);

  await pet.evaluate('location.reload(); true');
  await wait(650);
  point = await centre(pet);
  await mouseClick(pet, point, 1);
  await wait(DOUBLE_GAP);
  await mouseClick(pet, point, 2);
  await wait(300);
  result.doubleClick = await petStatus(pet);
  result.playerOpened = result.doubleClick.status === '正在打开播放器';

  await player.evaluate('window.lumi.enterMini(); true');
  await wait(400);
  result.petRestored = (await pet.evaluate('document.readyState')) === 'complete';

  await pet.evaluate(`document.getElementById('petWrap').focus(); true`);
  await pet.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  });
  await pet.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  });
  await wait(180);
  result.keyboard = await petStatus(pet);
  result.errors = [...pet.errors, ...player.errors];

  const assertions = [
    ['transparent background', result.singleClick.background === 'rgba(0, 0, 0, 0)'],
    ['single click responds', result.singleClick.status === '还没有歌曲'],
    ['double click is not a single click', result.doubleClick.status === '正在打开播放器'],
    ['double click opens player', result.playerOpened === true],
    ['pet can return from player', result.petRestored === true],
    ['keyboard toggles playback', result.keyboard.status === '还没有歌曲'],
    ['no renderer exceptions', result.errors.length === 0],
  ];
  result.assertions = Object.fromEntries(assertions);
  console.log(JSON.stringify(result, null, 2));

  pet.socket.close();
  player.socket.close();
  if (assertions.some(([, passed]) => !passed)) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
