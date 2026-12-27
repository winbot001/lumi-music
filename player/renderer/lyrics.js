'use strict';

/* ---------------------------------------------------------------
   Lumi · 桌面歌词独立窗（Phase 7 / P7-1）

   - 只 consume 主进程推来的归一化载荷（lyrics:line / lyrics:changed），
     本页不做任何歌词解析，避免和播放器里的 LRC 逻辑分叉；
   - 双行排版：当前句高亮微光 + 下一句半透明预告；
   - 没有同步歌词时优雅显示歌名 / 歌手，而不是空白；
   - 锁定 = 整窗点击穿透（主进程 setIgnoreMouseEvents），解锁才浮出工具条。
--------------------------------------------------------------- */

(() => {
  const api = window.lumi || {};
  const $ = (id) => document.getElementById(id);

  const body = document.body;
  const shell = $('lyricsShell');
  const bodyEl = shell ? shell.querySelector('.lyrics-body') : null;
  const toolbar = $('lyricsToolbar');
  const currentEl = $('lyricsCurrent');
  const nextEl = $('lyricsNext');
  const metaEl = $('lyricsMeta');
  const lockBtn = toolbar ? toolbar.querySelector('[data-act="lock"]') : null;

  const state = {
    line: '',
    nextLine: '',
    playing: false,
    title: '',
    artist: '',
    index: -1,
    locked: true,
    fontScale: 1,
  };

  function applyScale(scale) {
    const value = Number.isFinite(scale) ? Math.min(1.8, Math.max(0.8, scale)) : 1;
    state.fontScale = value;
    document.documentElement.style.setProperty('--lyrics-scale', String(value));
  }

  function setLocked(locked) {
    state.locked = !!locked;
    body.classList.toggle('locked', state.locked);
    if (lockBtn) {
      lockBtn.classList.toggle('is-on', state.locked);
      lockBtn.title = state.locked ? '已锁定：点击穿透，不挡桌面操作' : '点击锁定并打开穿透';
      lockBtn.setAttribute('aria-label', state.locked ? '已锁定点击穿透' : '锁定歌词窗');
    }
  }

  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  // 先显示真实行，再附加不遮字的入场反馈。占位文案仅写入 DOM，不写回同步状态。
  function render(animate = false) {
    const hasLyricLine = !!state.line;
    const hasSyncedFrame = !!(state.title || state.artist);
    body.classList.toggle('nolyrics', !hasLyricLine);
    body.classList.toggle('playing', !!state.playing);
    body.classList.toggle('paused', !state.playing);

    if (hasLyricLine) {
      setText(currentEl, state.line);
      setText(nextEl, state.nextLine);
      setText(metaEl, [state.title, state.artist].filter(Boolean).join(' · ') || 'Lumi 桌面歌词');
    } else {
      setText(currentEl, state.title || (hasSyncedFrame ? state.artist : '还没有在播放'));
      setText(nextEl, (state.title && state.artist) || (hasSyncedFrame ? '准备歌词中…' : 'Lumi 会在这里陪你逐句听'));
      setText(metaEl, state.title ? '等待同步歌词' : '');
    }
    window.LumiFocusLyrics?.line(bodyEl, currentEl, JSON.stringify([state.title, state.artist]),
      hasLyricLine ? state.index : -1, animate && state.playing);
  }

  function applyPayload(payload, animate) {
    if (!payload || typeof payload !== 'object') return;
    if (typeof payload.locked === 'boolean') setLocked(payload.locked);
    if (Number.isFinite(payload.fontScale) && payload.fontScale !== state.fontScale) applyScale(payload.fontScale);
    if (typeof payload.line === 'string') state.line = payload.line;
    if (typeof payload.nextLine === 'string') state.nextLine = payload.nextLine;
    if (typeof payload.playing === 'boolean') state.playing = payload.playing;
    state.title = typeof payload.title === 'string' ? payload.title : state.title;
    state.artist = typeof payload.artist === 'string' ? payload.artist : state.artist;
    state.index = Number.isFinite(payload.index) ? payload.index : state.index;

    render(animate);
  }

  // ------------------------------------------------------------- IPC

  let receivedPush = false;
  function onFrame(payload) {
    receivedPush = true;
    applyPayload(payload, true);
  }
  api.onLyricsLine?.(onFrame);
  api.onLyricsChanged?.(onFrame);
  if (typeof api.onLyricsLock === 'function') {
    api.onLyricsLock((payload) => {
      if (payload && typeof payload.locked === 'boolean') setLocked(payload.locked);
    });
  }

  if (typeof api.lyricsGetState === 'function') {
    Promise.resolve(api.lyricsGetState())
      .then((snapshot) => { if (!receivedPush) applyPayload(snapshot, false); })
      .catch(() => {});
  }

  // ------------------------------------------------------------- 工具条

  if (toolbar) {
    toolbar.addEventListener('click', async (event) => {
      const btn = event.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === 'lock') {
        const locked = !state.locked;
        setLocked(locked);
        try {
          await api.lyricsSetLock?.(locked);
        } catch {
          /* 主进程不可用时保持本地视觉状态 */
        }
        return;
      }
      if (act === 'font-down' || act === 'font-up') {
        const delta = act === 'font-up' ? 0.1 : -0.1;
        applyScale(state.fontScale + delta);
        try {
          const snapshot = await api.lyricsFont?.(delta);
          if (snapshot && Number.isFinite(snapshot.fontScale)) applyScale(snapshot.fontScale);
        } catch {
          /* ignore */
        }
        return;
      }
      if (act === 'close') {
        try {
          await api.lyricsClose?.();
        } catch {
          /* ignore */
        }
      }
    });
  }

  // 双击歌词本体 = 快速在「锁定 / 解锁」之间切换，和托盘菜单口径一致。
  if (shell) {
    shell.addEventListener('dblclick', () => {
      if (state.locked) return;
      setLocked(true);
      Promise.resolve(api.lyricsSetLock?.(true)).catch(() => {});
    });
  }

  applyScale(1);
  setLocked(true);
  render();
})();
