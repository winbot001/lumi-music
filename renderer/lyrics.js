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
    swapTimer: 0,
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

  // 换行时先让旧的当前句轻轻沉下去，再换文本回弹：只用 class 触发 CSS transform。
  function swapLines(line, nextLine) {
    if (!bodyEl) return;
    const changed = line !== state.line;
    state.line = line;
    state.nextLine = nextLine;
    if (!changed) {
      setText(nextEl, nextLine);
      return;
    }
    bodyEl.classList.add('is-swapping');
    if (state.swapTimer) clearTimeout(state.swapTimer);
    state.swapTimer = window.setTimeout(() => {
      setText(currentEl, line);
      setText(nextEl, nextLine);
      bodyEl.classList.remove('is-swapping');
      state.swapTimer = 0;
    }, 130);
  }

  function render() {
    const hasLyricLine = !!state.line;
    const hasSyncedFrame = !!(state.title || state.artist);
    body.classList.toggle('nolyrics', !hasLyricLine);
    body.classList.toggle('playing', !!state.playing);
    body.classList.toggle('paused', !state.playing);

    if (hasLyricLine) {
      swapLines(state.line, state.nextLine || '');
      setText(metaEl, [state.title, state.artist].filter(Boolean).join(' · ') || 'Lumi 桌面歌词');
      return;
    }

    // 没有歌词行：优雅显示歌名与歌手，而不是留白。
    const title = state.title || (hasSyncedFrame ? '' : '还没有在播放');
    const sub = state.artist || (state.title ? '准备歌词中…' : 'Lumi 会在这里陪你逐句听');
    if (state.line !== title) {
      state.line = title;
      state.nextLine = sub;
      setText(currentEl, title);
      setText(nextEl, sub);
      if (bodyEl) bodyEl.classList.remove('is-swapping');
    } else {
      setText(nextEl, sub);
    }
    setText(metaEl, state.title ? '等待同步歌词' : '');
  }

  function applyPayload(payload, options) {
    if (!payload || typeof payload !== 'object') return;
    const opts = options && typeof options === 'object' ? options : {};
    if (typeof payload.locked === 'boolean') setLocked(payload.locked);
    if (Number.isFinite(payload.fontScale) && payload.fontScale !== state.fontScale) applyScale(payload.fontScale);
    const nextLineValue = typeof payload.line === 'string' ? payload.line : state.line;
    const nextNext = typeof payload.nextLine === 'string' ? payload.nextLine : state.nextLine;
    state.playing = !!payload.playing;
    state.title = typeof payload.title === 'string' ? payload.title : state.title;
    state.artist = typeof payload.artist === 'string' ? payload.artist : state.artist;
    state.index = Number.isFinite(payload.index) ? payload.index : state.index;

    if (opts.instant || !opts.animate) {
      state.line = nextLineValue;
      state.nextLine = nextNext;
      body.classList.toggle('nolyrics', !state.line);
      body.classList.toggle('playing', state.playing);
      body.classList.toggle('paused', !state.playing);
      if (state.line) {
        setText(currentEl, state.line);
        setText(nextEl, state.nextLine || '');
        setText(metaEl, [state.title, state.artist].filter(Boolean).join(' · ') || 'Lumi 桌面歌词');
      } else {
        // 交给 render() 的"无歌词优雅排版"分支。
        state.line = '';
        render();
      }
      return;
    }
    render();
  }

  // ------------------------------------------------------------- IPC

  if (typeof api.onLyricsLine === 'function') {
    api.onLyricsLine((payload) => applyPayload(payload, { instant: true }));
  }
  if (typeof api.onLyricsChanged === 'function') {
    api.onLyricsChanged((payload) => applyPayload(payload, { instant: false }));
  }
  if (typeof api.onLyricsLock === 'function') {
    api.onLyricsLock((payload) => {
      if (payload && typeof payload.locked === 'boolean') setLocked(payload.locked);
    });
  }

  if (typeof api.lyricsGetState === 'function') {
    Promise.resolve(api.lyricsGetState())
      .then((snapshot) => applyPayload(snapshot, { instant: true }))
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