#!/usr/bin/env node
'use strict';

/**
 * Phase 7 端到端验收驱动（真实 Electron + CDP）。
 *
 * 前置：应用必须以 `--remote-debugging-port=9222` 启动，且使用独立
 * `--user-data-dir`，避免影响前台实例。
 *
 * 产出（默认写到 .agent-progress/phase7-verify/）：
 *   lyrics-window.png          独立透明桌面歌词窗（当前句 + 下一句 + 工具条）
 *   pet-volume-arc.png         滚轮调音量时的胸口弧形音量条
 *   pet-volume-arc-zoom.png    同一帧胸口区域 4× 裁剪（真实渲染放大，便于看清 2.4px 弧线）
 *   pet-chat-reply.png         离线问答后桌宠气泡回应
 *   settings-phase7.png        设置页「桌面歌词与在场 / 对话与语音」区块
 *   settings-phase7-voice.png  设置页「对话与语音（可选）」区块特写
 *   phase7-summary.json        状态快照 / 控制台错误 / 托盘项 / 几何
 */

const fs = require('node:fs');
const path = require('node:path');

const CDP_URL = process.env.LUMI_CDP_URL || 'http://127.0.0.1:9222';
const OUT_DIR = path.resolve(process.env.LUMI_VERIFY_OUT || '.agent-progress/phase7-verify');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
      const details = message.params && message.params.exceptionDetails;
      errors.push(details && details.exception ? String(details.exception.description || details.text) : 'runtime exception');
    }
    if (message.method === 'Log.entryAdded') {
      const entry = message.params && message.params.entry;
      if (entry && entry.level === 'error') errors.push(entry.text || 'log error');
    }
    if (message.method === 'Runtime.consoleAPICalled') {
      const type = message.params && message.params.type;
      if (type === 'error') {
        const args = (message.params.args || []).map((arg) => arg.value || arg.description || '').join(' ');
        errors.push(args || 'console.error');
      }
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
      userGesture: true,
    });
    const details = response.result && response.result.exceptionDetails;
    if (details) {
      throw new Error((details.exception && details.exception.description) || details.text || 'evaluation failed');
    }
    return response.result.result.value;
  };

  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');

  /** @param {{clip?: {x:number,y:number,width:number,height:number,scale:number}}} [options] */
  async function screenshot(file, options = {}) {
    const params = { format: 'png', fromSurface: true, captureBeyondViewport: false };
    if (options.clip) params.clip = { ...options.clip };
    const shot = await send('Page.captureScreenshot', params);
    const output = path.join(OUT_DIR, file);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, Buffer.from(shot.result.data, 'base64'));
    return output;
  }

  return { socket, send, evaluate, screenshot, errors };
}

const PLAYING_STATE = `{
  playing: true,
  title: 'Moss & Brass',
  artist: '坂本龙一 Ryuichi Sakamoto',
  cover: '',
  beat: 0.72,
  hasTrack: true,
  muted: false,
  volume: 0.85
}`;

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const summary = { startedAt: new Date().toISOString(), steps: {}, errors: {}, shots: {} };

  const player = await connect('/index.html');
  const pet = await connect('/pet.html');

  // ---------------------------------------------------------------- 1. 播放态 + 歌词推送
  await player.evaluate('window.__snapshot ? window.__snapshot("nowplaying") : null');
  await wait(800);
  await player.evaluate(`window.lumi.publishState(${PLAYING_STATE})`);
  await player.evaluate(`window.lumi.publishLyrics({
    line: '时间在这里放慢到半拍的流速',
    nextLine: '光影从百叶窗缝隙滑过琴键',
    playing: true,
    title: 'Moss & Brass',
    artist: '坂本龙一 Ryuichi Sakamoto',
    index: 3
  })`);
  // 听歌态分档有 4000ms 防抖，等它切到 vibe_* 再截图，跟唱守卫才成立。
  await wait(4600);
  summary.steps.petStanceAfterPlaying = await pet.evaluate(
    `(() => { const s = window.lumiPetPhase7.getDebugState(); return { stance: s.stance, sequence: s.sequence }; })()`
  );

  // ---------------------------------------------------------------- 1.5 跟唱律动（听歌态才触发）
  let singAlong = await pet.evaluate(
    `window.lumiPetPhase7.singAlong({ line: '尾音落在安静而温热的空气中', playing: true })`
  );
  if (!singAlong) {
    // 听歌态分档有 4000ms 防抖：若此刻还在 calm_float，显式切到 vibe_groove 再验一次。
    await pet.evaluate('window.lumiMotion.setStance("vibe_groove", { force: true })');
    await wait(400);
    singAlong = await pet.evaluate(
      `window.lumiPetPhase7.singAlong({ line: '尾音落在安静而温热的空气中', playing: true })`
    );
    summary.steps.singAlongUsedForcedStance = true;
  }
  summary.steps.singAlong = singAlong;
  summary.steps.singAlongDebug = await pet.evaluate(`(() => {
    const s = window.lumiPetPhase7.getDebugState();
    const m = window.lumiMotion.getDebugState();
    return { lastSingLine: s.lastSingLine, stance: m.stance, sequence: m.sequence, atom: m.atom, busy: m.busy };
  })()`);
  // 同一行重复推送不重复点头（去重）。
  summary.steps.singAlongRepeat = await pet.evaluate(
    `window.lumiPetPhase7.singAlong({ line: '尾音落在安静而温热的空气中', playing: true })`
  );
  // 剧场（Sequence）进行中绝不插队。
  await pet.evaluate('window.lumiMotion.playSequence("groove_buildup", { force: true })');
  await wait(250);
  summary.steps.singAlongDuringSequence = await pet.evaluate(
    `window.lumiPetPhase7.singAlong({ line: 'Sequence 进行中不该插队', playing: true })`
  );
  await wait(2600);
  // 睡眠态不触发。
  await pet.evaluate('window.lumiPetPhase7.presenceSleep()');
  await wait(400);
  summary.steps.singAlongWhileAsleep = await pet.evaluate(
    `window.lumiPetPhase7.singAlong({ line: '睡眠里不该跟唱', playing: true })`
  );
  summary.steps.asleepClass = await pet.evaluate('document.body.className');
  summary.steps.sleepAnimationsPaused = await pet.evaluate(
    `(() => ({ motionPaused: document.body.classList.contains('motion-paused'), presenceAsleep: document.body.classList.contains('presence-asleep') }))()`
  );
  await pet.evaluate('window.lumiPetPhase7.presenceWake()');
  await wait(1000);
  summary.steps.wakeClass = await pet.evaluate('document.body.className');
  await player.evaluate(`window.lumi.publishState(${PLAYING_STATE})`);
  await wait(1200);

  // ---------------------------------------------------------------- 2. 打开桌面歌词窗（解锁以显示工具条）
  summary.steps.lyricsToggle = await player.evaluate('window.lumi.lyricsToggle(true)');
  await wait(1400);
  await player.evaluate('window.lumi.lyricsSetLock(false)');
  await wait(1000);
  summary.steps.lyricsState = await player.evaluate('window.lumi.lyricsGetState()');

  const lyrics = await connect('/lyrics.html');
  await wait(700);
  summary.steps.lyricsDom = await lyrics.evaluate(`(() => ({
    bodyClass: document.body.className,
    current: (document.getElementById('lyricsCurrent') || {}).textContent || '',
    next: (document.getElementById('lyricsNext') || {}).textContent || '',
    meta: (document.getElementById('lyricsMeta') || {}).textContent || '',
    toolbarRect: (() => { const el = document.getElementById('lyricsToolbar'); const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height), opacity: getComputedStyle(el).opacity, inside: r.bottom <= innerHeight && r.right <= innerWidth }; })(),
    viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio }
  }))()`);
  summary.shots.lyricsWindow = await lyrics.screenshot('lyrics-window.png');

  // 锁定态：整窗点击穿透 + 工具条收起。
  await player.evaluate('window.lumi.lyricsSetLock(true)');
  await wait(700);
  summary.steps.lyricsLockedState = await lyrics.evaluate(
    `(() => ({ bodyClass: document.body.className, toolbarOpacity: getComputedStyle(document.getElementById('lyricsToolbar')).opacity }))()`
  );
  await player.evaluate('window.lumi.lyricsSetLock(false)');
  await wait(500);

  // ---------------------------------------------------------------- 3. 桌宠滚轮调音量
  await player.evaluate(`window.lumi.publishState(${PLAYING_STATE})`);
  await wait(1400);
  // 截图前统一切回听歌态，保证桌宠是"边听边调音量"的样子。
  await pet.evaluate('window.lumiMotion.setStance("vibe_groove", { force: true })');
  await pet.evaluate(`(() => {
    window.lumiBubble && window.lumiBubble.hide ? window.lumiBubble.hide() : null;
    document.body.classList.remove('show-hint');
    return true;
  })()`);
  const beforeVolume = await player.evaluate(
    `(() => { const f = document.getElementById('volFill'); return f ? f.style.width : ''; })()`
  );
  // 真实滚轮路径：nudgeVolume -> pet:volume-step -> 播放器改真实音量 -> player:state 回传。
  await pet.evaluate('window.lumiPetPhase7.wheel(-1, 2)');
  await wait(300);
  summary.steps.wheelResult = await pet.evaluate('window.lumiPetPhase7.wheel(1, 1)');
  await wait(800);
  const afterVolume = await player.evaluate(
    `(() => { const f = document.getElementById('volFill'); return f ? f.style.width : ''; })()`
  );
  summary.steps.volumeRoundTrip = { before: beforeVolume, after: afterVolume };
  await pet.evaluate('window.lumiBubble && window.lumiBubble.hide ? window.lumiBubble.hide() : null');
  await pet.evaluate('window.lumiPetPhase7.holdVolume(30000)');
  await wait(700);
  summary.steps.petVolumeState = await pet.evaluate('window.lumiPetPhase7.getDebugState()');
  summary.steps.petArcDash = await pet.evaluate(`(() => {
    const arc = document.querySelector('.volume-arc');
    const track = document.querySelector('.volume-arc-track');
    const label = document.getElementById('volumeLabel');
    const cs = getComputedStyle(arc);
    return {
      dasharray: cs.strokeDasharray,
      dashoffset: cs.strokeDashoffset,
      opacity: cs.opacity,
      trackOpacity: getComputedStyle(track).opacity,
      label: label ? label.textContent : '',
      labelOpacity: label ? getComputedStyle(label).opacity : '',
      bodyClass: document.body.className,
    };
  })()`);
  // 主图：真实渲染的桌宠窗口区域（机器人 + 胸口弧形音量条），不是后期绘制。
  summary.shots.petVolumeArc = await pet.screenshot('pet-volume-arc.png', {
    clip: { x: 56, y: 116, width: 150, height: 120, scale: 3 },
  });
  // 整窗原样另存一份，便于核对 260×236 正式窗口没有调试 UI。
  summary.shots.petVolumeArcWindow = await pet.screenshot('pet-volume-arc-window.png');
  // 胸口 4× 特写：看清 2.4px 弧线与百分比微标签。
  summary.shots.petVolumeArcZoom = await pet.screenshot('pet-volume-arc-zoom.png', {
    clip: { x: 94, y: 150, width: 96, height: 96, scale: 4 },
  });
  await pet.evaluate('window.lumiPetPhase7.wheel(-1, 2)');
  await wait(400);

  // ---------------------------------------------------------------- 4. 离线对话（问答 + 指令）
  await player.evaluate(`window.lumi.publishState(${PLAYING_STATE})`);
  await wait(500);
  await pet.evaluate(`(() => { document.body.classList.remove('show-hint'); return true; })()`);
  summary.steps.askNowPlaying = await player.evaluate("window.lumi.companionAsk('现在放什么歌')");
  await wait(2600);
  summary.steps.petBubble = await pet.evaluate(`(() => {
    const b = document.getElementById('bubble');
    const t = document.getElementById('statusText');
    return { text: t ? t.textContent : '', hudOn: document.body.classList.contains('hud-on'), bubbleMood: b ? b.dataset.mood : '' };
  })()`);
  summary.shots.petChatReply = await pet.screenshot('pet-chat-reply.png');
  summary.shots.petChatReplyZoom = await pet.screenshot('pet-chat-reply-zoom.png', {
    clip: { x: 0, y: 0, width: 260, height: 120, scale: 2 },
  });

  // 指令：白名单动作真的被执行（不截图，只记录结果）。
  summary.steps.askFocus = await player.evaluate("window.lumi.companionAsk('开始专注 25 分钟')");
  await wait(400);
  summary.steps.focusAfterAsk = await player.evaluate('window.lumi.focusGet()');
  summary.steps.askStopFocus = await player.evaluate("window.lumi.companionAsk('停止专注')");
  await wait(400);
  summary.steps.askVolumeDown = await player.evaluate("window.lumi.companionAsk('小声一点')");
  await wait(300);
  summary.steps.askLyricsOpen = await player.evaluate("window.lumi.companionAsk('打开桌面歌词')");
  await wait(300);
  summary.steps.askUnknown = await player.evaluate("window.lumi.companionAsk('今天好安静')");
  await wait(300);

  // ---------------------------------------------------------------- 5.5 极简对话入口
  await player.evaluate(`(() => {
    const tab = document.querySelector('[data-tab="now"]');
    if (tab) tab.click();
    const btn = document.getElementById('btnCompanionOpen');
    if (btn) btn.click();
    const input = document.getElementById('companionInput');
    if (input) input.value = '现在放什么歌';
    return true;
  })()`);
  await wait(800);
  const barRect = await player.evaluate(`(() => {
    const bar = document.getElementById('companionBar');
    const r = bar.getBoundingClientRect();
    const reply = document.getElementById('companionReply');
    return { hidden: !!bar.hidden, x: r.x, y: r.y, width: r.width, height: r.height + (reply ? 30 : 0) };
  })()`);
  summary.steps.companionBar = barRect;
  summary.shots.companionInput = await player.screenshot('companion-input.png', {
    clip: {
      x: Math.max(0, Math.round(barRect.x) - 24),
      y: Math.max(0, Math.round(barRect.y) - 16),
      width: Math.round(barRect.width) + 48,
      height: Math.round(barRect.height) + 34,
      scale: 2,
    },
  });
  // 真正发一条，确认入口 → 输入 → 发送 → 桌宠回应整条链路。
  summary.steps.sendFromBar = await player.evaluate(`(async () => {
    document.getElementById('companionSend').click();
    await new Promise((r) => setTimeout(r, 2200));
    return {
      inputValue: document.getElementById('companionInput').value,
      reply: document.getElementById('companionReply').textContent,
      replyVisible: document.getElementById('companionReply').classList.contains('is-visible')
    };
  })()`);
  await wait(400);
  summary.shots.companionReply = await player.screenshot('companion-input-reply.png', {
    clip: {
      x: Math.max(0, Math.round(barRect.x) - 24),
      y: Math.max(0, Math.round(barRect.y) - 16),
      width: Math.round(barRect.width) + 48,
      height: Math.round(barRect.height) + 34,
      scale: 2,
    },
  });
  await player.evaluate("document.getElementById('companionClose').click()");
  await wait(300);

  // ---------------------------------------------------------------- 6. 设置页截图
  await player.evaluate(
    `(() => { const btn = document.querySelector('[data-act="settings"]'); if (btn) btn.click(); return true; })()`
  );
  await wait(800);
  summary.steps.settingsScroll = await player.evaluate(`(() => {
    const group = document.getElementById('settingsLyricsGroup');
    if (group) group.scrollIntoView({ block: 'start' });
    const scroller = document.querySelector('.content');
    return { group: !!group, scrollTop: scroller ? scroller.scrollTop : -1 };
  })()`);
  await wait(800);
  summary.steps.settingsToggles = await player.evaluate(`(() => {
    const rows = Array.from(document.querySelectorAll('#settingsLyricsGroup [data-system-toggle], #settingsCompanionGroup [data-system-toggle]'));
    return rows.map((row) => ({ key: row.dataset.systemToggle, pressed: row.getAttribute('aria-pressed'), on: row.classList.contains('on') }));
  })()`);
  summary.steps.presenceState = await player.evaluate('window.lumi.presenceGetState()');
  summary.steps.companionConfig = await player.evaluate('window.lumi.companionGetConfig()');
  summary.steps.systemTray = await player.evaluate(
    `(async () => { const s = await window.lumi.getSystemStatus(); return s.tray.items.map((i) => i.label); })()`
  );
  summary.steps.companionShortcut = await player.evaluate(
    `(async () => { const s = await window.lumi.getSystemStatus(); return s.companionShortcut; })()`
  );
  summary.shots.settingsPhase7 = await player.screenshot('settings-phase7.png');

  await player.evaluate(`(() => {
    const group = document.getElementById('settingsCompanionGroup');
    if (group) group.scrollIntoView({ block: 'start' });
    return true;
  })()`);
  await wait(700);
  summary.shots.settingsVoice = await player.screenshot('settings-phase7-voice.png');

  // ---------------------------------------------------------------- 7. 收尾：控制台错误
  await wait(600);
  summary.errors.player = player.errors;
  summary.errors.pet = pet.errors;
  summary.errors.lyrics = lyrics.errors;
  summary.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(OUT_DIR, 'phase7-summary.json'), JSON.stringify(summary, null, 2));

  const errorCount = player.errors.length + pet.errors.length + lyrics.errors.length;
  console.log(JSON.stringify({ ok: errorCount === 0, errorCount, shots: summary.shots }, null, 2));
  player.socket.close();
  pet.socket.close();
  lyrics.socket.close();
  if (errorCount) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});