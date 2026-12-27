'use strict';

/* ---------------------------------------------------------------
   Phase 9 · 窄屏布局 / 播放页 UI 的静态结构与样式断言

   只读 renderer/index.html + styles.css + app.js，不启动 Electron：
   1. 左侧抽屉的层叠上下文不再被 .app-shell 囚禁，遮罩不再吞掉导航点击；
   2. 图 1 的窄屏正在播放不重叠，且窄屏有音量入口 + popover；
   3. 图 2 的音频格式 / 专辑胶囊已彻底移除；
   4. 图 3 的「桌面歌词 / 锁定」按钮居中；
   5. 图 4 的同步歌词滚动轨道与 reduced-motion 降级；
   6. 图 5 的「经常听的歌曲」分区落在「我喜欢的」页面；
   7. 宽屏舞台：沉浸舞台按钮回到舞台网格内、无同步歌词不再占 116px 空高；
   8. 窄屏舞台：黑胶行吃掉多余高度，频谱卡紧贴底栏上方留白；
   9. 绿灯（最大化）：按显示器工作区确定性铺满，再次点击还原，且不污染持久化尺寸。
--------------------------------------------------------------- */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const HTML = read('renderer/index.html');
const CSS = read('renderer/styles.css');
const APP_JS = read('renderer/app.js');
const MAIN_JS = read('main.js');

const NARROW_MARKER = '@media (max-width: 759px)';
const NARROW_CSS = CSS.slice(CSS.indexOf(NARROW_MARKER));

// 取「选择器 { ... }」的单条规则体（选择器必须出现在行首，避免误命中组合选择器）。
function ruleBody(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp('^\\s*' + escaped + '\\s*\\{');
  const lines = css.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!pattern.test(lines[i])) continue;
    let body = lines[i].slice(lines[i].indexOf('{') + 1);
    let j = i;
    while (body.indexOf('}') < 0) {
      j += 1;
      if (j >= lines.length) break;
      body += '\n' + lines[j];
    }
    return body.slice(0, body.indexOf('}'));
  }
  return null;
}

function zIndexOf(css, selector) {
  const body = ruleBody(css, selector);
  assert.ok(body !== null, `styles.css 里必须有 ${selector} 规则`);
  const match = body.match(/z-index\s*:\s*(-?\d+)\s*;/);
  return match ? Number(match[1]) : null;
}

// ---------------------------------------------------------------- 1. 抽屉层级

test('层叠修复: .app-shell 不再创建囚禁抽屉的层叠上下文', () => {
  const body = ruleBody(CSS, '.app-shell');
  assert.ok(body !== null, 'styles.css 必须还有 .app-shell 基础规则');
  assert.doesNotMatch(body, /z-index\s*:/, '.app-shell 不能设 z-index，否则 #navMenu 被锁在 #menuScrim 之下');
  assert.doesNotMatch(body, /(^|;)\s*opacity\s*:\s*(?!1\s*;)/, '.app-shell 不能持久化 opacity < 1');
  assert.doesNotMatch(body, /(^|;)\s*transform\s*:/, '.app-shell 不能持久化 transform');
  assert.doesNotMatch(body, /(^|;)\s*filter\s*:/, '.app-shell 不能持久化 filter');
});

test('层叠修复: 主内容 < 遮罩 < 队列 < 抽屉 的层级顺序', () => {
  const mainCol = zIndexOf(CSS, '.main-col');
  const scrim = zIndexOf(CSS, '.menu-scrim');
  const queue = zIndexOf(CSS, '.queue-panel');
  const drawer = zIndexOf(NARROW_CSS, '.sidebar');
  assert.equal(mainCol, 1, '.main-col 承载主内容层级');
  assert.equal(scrim, 45, '#menuScrim 遮罩层级');
  assert.equal(queue, 52, '#queuePanel 队列层级');
  assert.equal(drawer, 55, '窄屏 #navMenu 抽屉层级');
  assert.ok(mainCol < scrim, '主内容必须在遮罩之下');
  assert.ok(scrim < queue, '遮罩必须在队列面板之下');
  assert.ok(queue < drawer, '队列面板必须在导航抽屉之下');
});

test('层叠修复: 窄屏抽屉与遮罩的 DOM 关系可安全命中', () => {
  const navIndex = HTML.indexOf('id="navMenu"');
  const shellIndex = HTML.indexOf('id="appShell"');
  const scrimIndex = HTML.indexOf('id="menuScrim"');
  assert.ok(navIndex > shellIndex, '#navMenu 仍应在 #appShell 内');
  assert.ok(scrimIndex > navIndex, '#menuScrim 在文档流中晚于抽屉');
  assert.doesNotMatch(CSS, /\.app-shell\s*\{[^}]*z-index\s*:/s);
});

// ---------------------------------------------------------------- 2. 窄屏正在播放 + 音量

test('窄屏正在播放: 改为从顶部排布，黑胶辐射画布缩到 268px', () => {
  assert.match(NARROW_CSS, /\.view-now\s*\{\s*justify-content:\s*flex-start;/);
  const canvasBody = ruleBody(NARROW_CSS, '.vinyl-radial-canvas');
  assert.ok(canvasBody !== null, '窄屏必须有 .vinyl-radial-canvas 覆盖');
  assert.match(canvasBody, /width:\s*268px;/);
  assert.match(canvasBody, /height:\s*268px;/);
});

test('窄屏正在播放: 底部为播放栏留出 140px 且收紧竖向间距', () => {
  assert.match(NARROW_CSS, /\.content\s*\{[^}]*padding:\s*14px 16px 140px;/s);
  assert.match(NARROW_CSS, /\.stage-grid\s*\{[^}]*gap:\s*8px;/s);
  assert.match(NARROW_CSS, /\.stage-meta-panel\s*\{[^}]*gap:\s*8px;/s);
});

test('窄屏音量: 不再 display:none，而是紧凑按钮 + 悬浮滑条', () => {
  const dockBody = ruleBody(NARROW_CSS, '.dock-volume');
  assert.ok(dockBody !== null, '窄屏必须有 .dock-volume 规则');
  assert.doesNotMatch(dockBody, /display:\s*none/, '窄屏不能把音量区直接隐藏');
  assert.match(dockBody, /position:\s*relative/);
  assert.doesNotMatch(NARROW_CSS, /\.dock-volume\s*\{\s*display:\s*none;?\s*\}/);
  assert.match(NARROW_CSS, /\.dock-volume \.vol-btn\s*\{/);
  assert.match(NARROW_CSS, /\.dock-volume\.popover-open \.vol-popover\s*\{/);
  assert.match(NARROW_CSS, /\.vol-popover-mute\s*\{/);
  assert.match(NARROW_CSS, /\.vol-popover \.vol-val\s*\{/);
  assert.match(CSS, /\.vol-btn-val\s*\{/, '音量按钮要显示当前音量数字');
});

test('窄屏音量: HTML 提供 popover、静音图标与微显数字', () => {
  assert.match(HTML, /id="volPopover"[^>]*class="vol-popover"/);
  assert.match(HTML, /id="volPopMute"[^>]*class="vol-btn vol-popover-mute"/);
  assert.match(HTML, /class="vol-btn-val"/);
  const popIndex = HTML.indexOf('id="volPopover"');
  const trackIndex = HTML.indexOf('id="volTrack"');
  const muteIndex = HTML.indexOf('id="volPopMute"');
  assert.ok(muteIndex > popIndex && muteIndex < trackIndex, '静音图标在滑条上方（DOM 顺序先于滑条）');
  assert.match(HTML, /id="volBtn"[^>]*aria-controls="volPopover"/);
});

test('窄屏音量: app.js 接线滚轮调音 / 点空白与 ESC 收起', () => {
  assert.match(APP_JS, /volBtn\.addEventListener\('wheel'/);
  assert.match(APP_JS, /setVolumePopoverOpen/);
  assert.match(APP_JS, /popover-open/);
  assert.match(APP_JS, /e\.key !== 'Escape' \|\| !isVolumePopoverOpen\(\)/);
  assert.match(APP_JS, /document\.addEventListener\('pointerdown'/);
  assert.match(APP_JS, /volPopMute\.addEventListener\('click'/);
  assert.match(APP_JS, /vol-btn-val/);
});

// ---------------------------------------------------------------- 3. 冗余胶囊

test('图 2: 音频格式 / 专辑胶囊已从 HTML 与 CSS 移除', () => {
  assert.doesNotMatch(HTML, /meta-badges/);
  assert.doesNotMatch(HTML, /npSourceBadge|npAlbumBadge/);
  assert.doesNotMatch(CSS, /\.meta-badges/);
  assert.doesNotMatch(CSS, /#npSourceBadge|#npAlbumBadge/);
  assert.doesNotMatch(APP_JS, /npSourceBadge|npAlbumBadge/);
});

test('图 2: 沉浸舞台仍保留自己的 Lumi Audio 胶囊', () => {
  assert.match(HTML, /id="immBadge" class="meta-badge"/);
  assert.match(APP_JS, /immBadge'\)\.textContent = formatAudioQuality\(t\)/);
});

// ---------------------------------------------------------------- 4. 正在播放页胶囊清理

test('图 3: 桌面歌词 / 锁定胶囊已从正在播放页移除，功能入口保留在设置页', () => {
  assert.doesNotMatch(HTML, /stage-lyrics-actions/, '正在播放页不再有这两个胶囊的容器');
  assert.doesNotMatch(HTML, /btnDesktopLyrics|btnLyricsLock|btnDesktopLyricsLabel|btnLyricsLockLabel/);
  assert.doesNotMatch(CSS, /\.stage-lyrics-actions/, '只服务已删元素的样式必须清掉');
  assert.doesNotMatch(CSS, /\.lyrics-mini-btn/, '只服务已删元素的样式必须清掉');
  assert.doesNotMatch(APP_JS, /btnDesktopLyrics|btnLyricsLock|toggleDesktopLyrics|toggleLyricsLock/);
  // 功能本身仍在设置页（data-system-toggle）与托盘可用，主进程 IPC 不改。
  assert.match(HTML, /data-system-toggle="desktopLyrics"/);
  assert.match(HTML, /data-system-toggle="lyricsClickThrough"/);
  assert.match(APP_JS, /data-system-toggle/);
  assert.match(APP_JS, /applyLyricsState/);
  assert.match(MAIN_JS, /ipcMain\.handle\('lyrics:toggle'/);
  assert.match(MAIN_JS, /ipcMain\.handle\('lyrics:set-lock'/);
});

// ---------------------------------------------------------------- 5. 同步歌词滚动

test('图 4: .lyrics-box.is-synced 是带上下渐隐的固定取景框', () => {
  const body = ruleBody(CSS, '.lyrics-box.is-synced');
  assert.ok(body !== null);
  assert.match(body, /overflow:\s*hidden/);
  assert.match(body, /mask-image:\s*linear-gradient\(/);
  assert.match(body, /height:\s*148px/);
});

test('图 4: .lyrics-track 只用 transform 做 0.42s 柔和滚动', () => {
  const track = ruleBody(CSS, '.lyrics-track');
  assert.ok(track !== null);
  assert.match(track, /transition:\s*transform 0\.42s cubic-bezier\(0\.22, 0\.8, 0\.36, 1\)/);
  assert.match(track, /will-change:\s*transform/);
});

test('图 4: prefers-reduced-motion 下关闭歌词滚动动画', () => {
  const start = CSS.indexOf('@media (prefers-reduced-motion: reduce)');
  assert.ok(start >= 0, '必须有 prefers-reduced-motion 降级');
  const block = CSS.slice(start, CSS.indexOf('}', CSS.indexOf('.lyrics-track', start)) + 1);
  assert.match(block, /\.lyrics-track\s*\{\s*transition:\s*none;/);
});

test('图 4: app.js 把同步歌词包进 .lyrics-track 并用 translate3d 上滚', () => {
  assert.match(APP_JS, /className = 'lyrics-track'/);
  assert.match(APP_JS, /classList\.add\('is-synced'\)/);
  assert.match(APP_JS, /track\.style\.transform = `translate3d\(0, \$\{shift\}px, 0\)`/);
  assert.match(APP_JS, /playerUi\.buildFallbackLyrics/);
  assert.match(APP_JS, /playerUi\.computeLyricsShift/);
  assert.match(HTML, /<script src="player-ui-logic\.js"><\/script>/);
  assert.ok(
    HTML.indexOf('<script src="player-ui-logic.js"></script>') < HTML.indexOf('<script src="app.js"></script>'),
    'player-ui-logic.js 必须先于 app.js 加载'
  );
});

// ---------------------------------------------------------------- 6. 经常听的歌曲

test('图 5: 「我喜欢的」页面里有经常听的歌曲分区', () => {
  const sectionStart = HTML.indexOf('data-view="liked"');
  const sectionEnd = HTML.indexOf('</section>', sectionStart);
  assert.ok(sectionStart > 0 && sectionEnd > sectionStart);
  const section = HTML.slice(sectionStart, sectionEnd);
  assert.match(section, /id="likedFrequent"/);
  assert.match(section, /id="likedFrequentList"/);
  assert.match(section, /经常听的歌曲/);
  assert.match(section, /id="likedFrequentHint"/);
});

test('图 5: 常听分区样式与红心 / 次数胶囊齐备', () => {
  assert.match(CSS, /\.liked-frequent\s*\{/);
  assert.match(CSS, /\.liked-frequent\[hidden\]\s*\{\s*display:\s*none;/);
  assert.match(CSS, /\.frequent-count\s*\{/);
  assert.match(CSS, /\.frequent-row/);
});

test('图 5: app.js 用纯逻辑匹配常听曲目并渲染次数 + 红心', () => {
  assert.match(APP_JS, /playerUi\.matchFrequentTracks/);
  assert.match(APP_JS, /frequentTopTracks/);
  assert.match(APP_JS, /syncFrequentTopTracks/);
  assert.match(APP_JS, /renderFrequentTracks/);
  assert.match(APP_JS, /makeFrequentRow/);
  assert.match(APP_JS, /\$\{entry\.count\} 段/);
  assert.match(APP_JS, /听歌统计记录，不是歌曲播放次数/);
  assert.match(APP_JS, /toggleTrackLike\(t\); \}/);
  // 红心为空但常听有数据时，不再显示空占位图
  assert.match(APP_JS, /items\.length === 0 && frequent\.length === 0/);
  // 记忆快照里直接取 topTracks
  assert.match(APP_JS, /syncFrequentTopTracks\(memoryPanel\.data\.topTracks\)/);
});

// ---------------------------------------------------------------- 7. 宽屏舞台布局

test('顶栏: 沉浸舞台入口移入 .title-actions 并排在待播队列按钮左侧', () => {
  assert.doesNotMatch(HTML, /now-stage-tools/, '页面内不能再留浮层工具行容器');
  assert.doesNotMatch(CSS, /\.now-stage-tools/, '工具行样式必须删除，避免空行占位');
  assert.doesNotMatch(CSS, /\.stage-immersive-btn/, '旧胶囊样式已不再使用');

  const actionsIndex = HTML.indexOf('<div class="title-actions">');
  const immersiveIndex = HTML.indexOf('id="btnImmersive"');
  const queueIndex = HTML.indexOf('id="btnQueue"');
  assert.ok(actionsIndex >= 0, '顶栏必须有 .title-actions');
  assert.ok(immersiveIndex > actionsIndex, '#btnImmersive 必须在 .title-actions 内');
  assert.ok(immersiveIndex < queueIndex, '#btnImmersive 放在待播队列按钮左侧');
  assert.match(HTML, /id="btnImmersive" class="icon-btn" title="沉浸舞台" aria-label="沉浸舞台"/);
  assert.match(APP_JS, /classList\.toggle\('active', open\)/, '激活态仍用 .active');
  assert.match(APP_JS, /btn\.title = open \? '退出沉浸舞台' : '沉浸舞台'/);
});

test('宽屏舞台: .stage-grid 两列等高、左侧从顶部起排', () => {
  const grid = ruleBody(CSS, '.stage-grid');
  assert.ok(grid !== null);
  assert.match(grid, /max-width:\s*900px/);
  assert.match(grid, /width:\s*100%/);
  assert.match(grid, /margin:\s*0 auto/);
  // 两列等高：右列撑满左侧「封面 / 黑胶 + 切换胶囊」决定的行高。
  assert.match(grid, /align-items:\s*stretch/, '两列必须等高才能让频谱与左侧胶囊行同底边');

  const visual = ruleBody(CSS, '.stage-visual');
  assert.ok(visual !== null);
  assert.match(visual, /justify-content:\s*flex-start/, '左侧内容从顶部起排，保持原有高度');
});

test('宽屏舞台: 右列歌词置顶、频谱贴底并与左侧切换胶囊行同一底边', () => {
  const panel = ruleBody(CSS, '.stage-meta-panel');
  assert.ok(panel !== null);
  assert.match(panel, /display:\s*flex/);
  assert.match(panel, /flex-direction:\s*column/);
  assert.match(panel, /gap:\s*16px/);
  assert.match(panel, /justify-content:\s*space-between/, '歌名 / 歌词置顶，频谱贴底');
  assert.match(panel, /height:\s*100%/, '右列高度必须撑满 .stage-grid 的行高');

  const spectrum = ruleBody(CSS, '.spectrum-card');
  assert.ok(spectrum !== null);
  assert.match(spectrum, /flex:\s*0\s+0\s+auto/, '歌词变长时频谱不被压缩');
  assert.match(spectrum, /margin-top:\s*auto/, '最后一项频谱卡贴住右列底部');
});

test('宽屏舞台: 右列常驻「歌名 + 歌手」信息块位于歌词之前，角标挂在歌名右侧', () => {
  const panelStart = HTML.indexOf('<div class="stage-meta-panel">');
  const panelEnd = HTML.indexOf('</section>', panelStart);
  assert.ok(panelStart > 0 && panelEnd > panelStart);
  const panel = HTML.slice(panelStart, panelEnd);

  const trackMeta = panel.indexOf('<div class="stage-track-meta">');
  const titleIndex = panel.indexOf('id="npTitle"');
  const artistIndex = panel.indexOf('id="npArtist"');
  const lyricsIndex = panel.indexOf('id="lyricsBox"');
  assert.ok(trackMeta > 0, '右列必须有 .stage-track-meta 常驻信息块');
  assert.ok(titleIndex > trackMeta && artistIndex > titleIndex, '#npTitle 后接 #npArtist');
  assert.ok(lyricsIndex > artistIndex, '#lyricsBox 仍排在歌名信息块下方');
  assert.match(panel, /<h1 id="npTitle" class="stage-track-title">/);
  assert.match(panel, /<p id="npArtist" class="stage-track-artist">/);

  // 来源角标不再是独立一整行：它挂在 .stage-track-meta 内部。
  const badgeIndex = panel.indexOf('id="lyricsSourceBadge"');
  assert.ok(badgeIndex > trackMeta && badgeIndex < lyricsIndex, '角标在歌名块内、歌词之前');

  const trackMetaCss = ruleBody(CSS, '.stage-track-meta');
  assert.ok(trackMetaCss !== null);
  assert.match(trackMetaCss, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto/, '歌名与角标同一行');
  assert.match(trackMetaCss, /margin:\s*0/, '与右列顶部间距为 0');

  const title = ruleBody(CSS, '.stage-track-title');
  assert.ok(title !== null);
  assert.match(title, /font-size:\s*2[234]px/);
  assert.match(title, /font-weight:\s*700/);
  assert.match(title, /color:\s*#fff/);
  assert.match(title, /text-overflow:\s*ellipsis/);
  assert.match(title, /white-space:\s*nowrap/, '歌名单行省略');

  const artist = ruleBody(CSS, '.stage-track-artist');
  assert.ok(artist !== null);
  assert.match(artist, /font-size:\s*1[34](\.5)?px/);
  assert.match(artist, /color:\s*var\(--text-secondary\)/);

  const top = ruleBody(CSS, '.stage-meta-top');
  assert.ok(top !== null, '歌名块 + 歌词区必须收进上组以控制 8~10px 间距');
  assert.match(top, /gap:\s*(8|9|10)px/);
  assert.match(top, /flex-direction:\s*column/);

  const badge = ruleBody(CSS, '.stage-track-meta .lyrics-source-badge');
  assert.ok(badge !== null, '角标必须有歌名右侧的位置覆盖');
  assert.match(badge, /grid-area:\s*1\s*\/\s*2/);

  // app.js 里的写入必须落在真实节点上。
  assert.match(APP_JS, /\$\('#npTitle'\)\.textContent = t\.title/);
  assert.match(APP_JS, /\$\('#npArtist'\)\.textContent = stageArtist/);
});

test('宽屏舞台: .view-now 只做居中偏移，绝不声明 display（否则会覆盖 .view 的隐藏）', () => {
  const raw = ruleBody(CSS, '.view-now');
  assert.ok(raw !== null);
  // 断言前先剥掉 /* ... */ 注释：注释里为了解释原因会提到 display，不能算作声明。
  const body = raw.replace(/\/\*[\s\S]*?\*\//g, ' ');
  // 回归守护：.view-now 与 .view 同特异性且写在 .view 之后，
  // 一旦声明 display:flex 就会覆盖 .view{display:none}，
  // 切到资料库 / 设置页时「正在播放」舞台仍会显示并与当前页叠在一起。
  assert.doesNotMatch(body, /(^|[;{]\s*)display\s*:/, '.view-now 不能声明 display');
  assert.doesNotMatch(body, /(^|[;{]\s*)flex-direction\s*:/, '列方向由 .view.active 提供');
  // safe center 在内容略高时回退顶部对齐，避免 justify-content:center 的上下双向溢出抖动。
  assert.match(body, /justify-content:\s*(safe\s+)?center/);
  assert.match(body, /position:\s*relative/);

  // 视图切换依赖 .view 隐藏 + .view.active 显示这一组规则，必须保持完整。
  const view = ruleBody(CSS, '.view');
  assert.ok(view !== null);
  assert.match(view, /display:\s*none/);
  const active = ruleBody(CSS, '.view.active');
  assert.ok(active !== null);
  assert.match(active, /display:\s*flex/);
  assert.match(active, /flex-direction:\s*column/);

  const content = ruleBody(CSS, '.content');
  assert.ok(content !== null);
  assert.match(content, /padding:\s*22px\s+26px\s+96px/, '宽屏底部 96px 是给 .player-dock 留位，必须保留');
});

test('宽屏舞台: 无同步歌词时 .lyrics-box 不再强制 116px 空高', () => {
  const base = ruleBody(CSS, '.lyrics-box');
  assert.ok(base !== null);
  assert.doesNotMatch(base, /min-height:\s*116px/, '静态两行模式不再写死 116px');
  assert.match(base, /min-height:\s*0/, '右列高度应随歌名 + 歌手两行自然收缩');

  const synced = ruleBody(CSS, '.lyrics-box.is-synced');
  assert.ok(synced !== null, '同步歌词的固定取景框规则必须保留');
  assert.match(synced, /height:\s*148px/);
  assert.match(synced, /min-height:\s*148px/);

  const narrow = ruleBody(NARROW_CSS, '.lyrics-box');
  assert.ok(narrow !== null, '窄屏仍需调整 .lyrics-box 间距');
  assert.doesNotMatch(narrow, /min-height:\s*(116|82)px/, '窄屏也不能再写死固定最小高度');
  assert.match(narrow, /min-height:\s*0/);
});

test('窄屏舞台: 单列不套用 space-between，频谱仍靠列底贴住', () => {
  const narrow = ruleBody(NARROW_CSS, '.stage-meta-panel');
  assert.ok(narrow !== null, '窄屏必须有 .stage-meta-panel 覆盖');
  // 单列里 space-between 会把歌词与频谱拉到两端，窄屏改回顶部起排；
  // 频谱贴底靠第二行 auto + .spectrum-card 的 margin-top:auto。
  assert.match(narrow, /justify-content:\s*flex-start/);
  assert.match(narrow, /height:\s*auto/);
  assert.match(narrow, /margin-bottom:\s*0/);
  assert.match(narrow, /padding-bottom:\s*0/);
  assert.doesNotMatch(NARROW_CSS, /\.now-stage-tools\s*\{/, '工具行样式连窄屏覆盖也要删掉');

  // 窄屏常驻歌名：单列居中、字号减小，仍在歌词上方；角标缩到信息块右下角。
  const trackMeta = ruleBody(NARROW_CSS, '.stage-track-meta');
  assert.ok(trackMeta !== null, '窄屏必须有 .stage-track-meta 覆盖');
  assert.match(trackMeta, /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(trackMeta, /text-align:\s*center/);
  const narrowTitle = ruleBody(NARROW_CSS, '.stage-track-title');
  assert.ok(narrowTitle !== null);
  assert.match(narrowTitle, /text-align:\s*center/, '窄屏歌名居中');
  assert.match(narrowTitle, /font-size:\s*20px/, '窄屏歌名字号减小');
  const narrowArtist = ruleBody(NARROW_CSS, '.stage-track-artist');
  assert.ok(narrowArtist !== null);
  assert.match(narrowArtist, /text-align:\s*center/);
  const narrowBadge = ruleBody(NARROW_CSS, '.stage-track-meta .lyrics-source-badge');
  assert.ok(narrowBadge !== null);
  assert.match(narrowBadge, /grid-area:\s*3\s*\/\s*1/, '窄屏角标落在信息块最后一行右侧');
  assert.match(narrowBadge, /justify-self:\s*end/);
});

// ---------------------------------------------------------------- 8. 窄屏频谱贴底

test('窄屏贴底: 黑胶行吃掉多余高度，信息 + 频谱卡紧贴底栏上方', () => {
  const viewNow = ruleBody(NARROW_CSS, '.view-now');
  assert.ok(viewNow !== null, '窄屏必须有 .view-now 覆盖');
  assert.match(viewNow, /min-height:\s*100%/, '内容不足一屏时舞台要撑满可视区');
  assert.match(viewNow, /justify-content:\s*flex-start/, '仍从顶部排布，只把多余高度交给 .stage-grid');

  const grid = ruleBody(NARROW_CSS, '.stage-grid');
  assert.ok(grid !== null);
  assert.match(grid, /flex:\s*1/, '.stage-grid 必须吃掉 .view-now 的剩余高度');
  assert.match(
    grid,
    /grid-template-rows:\s*minmax\(auto,\s*1fr\)\s+auto/,
    '第一行（黑胶）弹性吃高，第二行（信息 + 频谱）按内容贴底；auto 下限保证矮窗口不裁切黑胶'
  );
  assert.match(grid, /align-content:\s*stretch/);

  const visual = ruleBody(NARROW_CSS, '.stage-visual');
  assert.ok(visual !== null, '窄屏必须有 .stage-visual 覆盖');
  assert.match(visual, /justify-content:\s*center/, '黑胶在被拉高的第一行里垂直居中');

  const meta = ruleBody(NARROW_CSS, '.stage-meta-panel');
  assert.ok(meta !== null, '窄屏必须有 .stage-meta-panel 覆盖');
  assert.match(meta, /margin-bottom:\s*0/);
  assert.match(meta, /padding-bottom:\s*0/);
});

test('窄屏贴底: .spectrum-card 仍是右列最后一项，后面没有其它兄弟节点', () => {
  const panelStart = HTML.indexOf('<div class="stage-meta-panel">');
  const panelEnd = HTML.indexOf('</section>', panelStart);
  assert.ok(panelStart > 0 && panelEnd > panelStart);
  const panel = HTML.slice(panelStart, panelEnd);
  const lyrics = panel.indexOf('id="lyricsBox"');
  const spectrum = panel.indexOf('class="spectrum-card"');
  assert.ok(lyrics > 0 && spectrum > lyrics, '频谱卡排在歌词框之后');

  // 频谱卡（含 canvas）收尾后直接是右列 / 网格 / section 的闭合，
  // 说明它是该列最后一项，不会再被其它元素把卡片顶离底部。
  assert.match(
    panel,
    /<div class="spectrum-card"[^>]*>\s*<canvas[^>]*><\/canvas>\s*<\/div>\s*<\/div>\s*<\/div>\s*$/
  );
});

// ---------------------------------------------------------------- 9. 绿灯铺满工作区

test('最大化: 不再交给系统 maximize，改为按显示器工作区 setBounds 精确铺满', () => {
  assert.doesNotMatch(MAIN_JS, /else\s+mainWindow\.maximize\(\)/, '禁止恢复裸的系统 maximize 分支');
  assert.doesNotMatch(MAIN_JS, /mainWindow\.maximize\(\)/, '不要再调用系统 maximize');
  // 按「窗口当前所在显示器」的工作区计算目标矩形，不覆盖任务栏、兼容多屏 / 混合 DPI。
  assert.match(MAIN_JS, /const area = screen\.getDisplayMatching\(cur\)\.workArea;/);
  assert.match(
    MAIN_JS,
    /mainWindow\.setBounds\(\{ x: area\.x, y: area\.y, width: area\.width, height: area\.height \}\)/
  );
});

test('最大化: 铺满前记忆原始 bounds，再次点击走 clamp 还原路径', () => {
  assert.match(MAIN_JS, /let maxedBounds = null;/, '记忆必须只存内存变量');
  assert.match(MAIN_JS, /const cur = mainWindow\.getBounds\(\);\s*maxedBounds = cur;/);
  assert.match(MAIN_JS, /const target = clampBoundsToWorkArea\(maxedBounds\);/);
  assert.match(MAIN_JS, /mainWindow\.setBounds\(target\);/, '再次点击要还原到铺满前的位置');
  // 系统原生最大化（Win+↑）时点击绿灯也必须还原，不能自相矛盾。
  assert.match(
    MAIN_JS,
    /if \(mainWindow\.isMaximized\(\)\) \{\s*maxedBounds = null;\s*suppressBoundsPersist = true;\s*mainWindow\.unmaximize\(\);/
  );
  // compact / mini 下不做奇怪的铺满动作。
  assert.match(
    MAIN_JS,
    /win:toggle-max'[\s\S]*?if \(!mainWindow \|\| mainWindow\.isDestroyed\(\) \|\| isMini\) return;/
  );
});

test('最大化: 铺满尺寸不落盘，退出后仍按铺满前尺寸启动', () => {
  assert.match(MAIN_JS, /let suppressBoundsPersist = false;/);
  assert.match(
    MAIN_JS,
    /mainWindow\.on\('resize',[\s\S]*?!maxedBounds && !suppressBoundsPersist/,
    'resize 防抖落盘必须跳过铺满过程中的中间尺寸'
  );
  assert.match(
    MAIN_JS,
    /mainWindow\.on\('move',[\s\S]*?!maxedBounds && !suppressBoundsPersist/,
    'move 防抖落盘同样要跳过'
  );
  // 还原时显式把原始 bounds 写回 windowBounds。
  assert.match(MAIN_JS, /store\.setDeferred\('windowBounds', target\);/);
});

// ---------------------------------------------------------------- 10. 离屏快照多尺寸

test('快照: snapSizes 支持多尺寸输出，且仍然不 show 主窗口', () => {
  assert.match(APP_JS, /window\.__appReady = true;/, 'renderer 必须提供 boot 完成信标');
  assert.match(MAIN_JS, /window\.__appReady === true && typeof window\.__snapshot === "function"/);
  assert.match(MAIN_JS, /const rawSizes = store\.get\('snapSizes', null\);/);
  assert.match(MAIN_JS, /player-\$\{name\}\$\{suffix\}\.png/);
  assert.match(MAIN_JS, /`@\$\{size\.w\}x\$\{size\.h\}`/);

  const start = MAIN_JS.indexOf('async function runSnapshot()');
  const end = MAIN_JS.indexOf('// ---------------------------------------------------------------- lifecycle', start);
  assert.ok(start > 0 && end > start, 'runSnapshot 必须仍独立存在');
  const body = MAIN_JS.slice(start, end);
  assert.doesNotMatch(body, /mainWindow\.(show|showInactive)\(/, '快照绝不能 show 主窗口');
  assert.match(body, /if \(petStates\.length\) petWindow\.showInactive\(\);/, 'petShots 为空时不能弹桌宠窗口');
});

test('compact button label and click share a target; in-flight reversal and clamped wide mode remain predictable', async()=>{
  const vm=require('node:vm');
  const controls={btnCompact:{classList:{toggle(){}},title:''},settingsCompactVal:{textContent:''}};
  const pending=[],window={innerWidth:719,lumi:{toggleCompact:target=>new Promise(resolve=>pending.push({target,resolve}))}};
  const context=vm.createContext({window,$:id=>controls[id.slice(1)],state:{tab:'now'},closeOverlays(){},
    document:{body:{classList:{remove(){},add(){}}}},syncLayoutTier:()=>vm.runInContext('syncCompactToggle()',context),
    requestAnimationFrame:fn=>fn(),isVisualizerVisible:()=>false});
  vm.runInContext(APP_JS.slice(APP_JS.indexOf('const WIDE_BREAKPOINT = '),APP_JS.indexOf('function syncScrim()'))+
    APP_JS.slice(APP_JS.indexOf('let morphSeq = 0;'),APP_JS.indexOf('function closeMenus()')),context);
  const sync=()=>vm.runInContext('syncCompactToggle()',context);
  const toggle=()=>vm.runInContext('toggleCompactMode()',context);
  for(const width of [719,720,759,760,1080]){
    window.innerWidth=width;sync();
    const expected=width>=760?'compact':'wide';
    assert.equal(controls.btnCompact.title,expected==='compact'?'切换到紧凑迷你窗':'切换回宽屏窗口');
    const promise=toggle();const call=pending.shift();assert.equal(call.target,expected);
    window.innerWidth=expected==='compact'?440:1080;call.resolve({compact:expected==='compact'});await promise;
  }
  window.innerWidth=1080;sync();
  const first=toggle(),firstCall=pending.shift();
  assert.equal(firstCall.target,'compact');
  assert.equal(controls.btnCompact.title,'切换回宽屏窗口');
  const second=toggle(),secondCall=pending.shift();
  assert.equal(secondCall.target,'wide');
  firstCall.resolve({cancelled:true,compact:true});await first;
  window.innerWidth=700;secondCall.resolve({compact:false});await second;
  assert.equal(controls.btnCompact.title,'切换到紧凑迷你窗');
  const third=toggle(),thirdCall=pending.shift();assert.equal(thirdCall.target,'compact');
  window.innerWidth=440;thirdCall.resolve({compact:true});await third;
  assert.equal(controls.btnCompact.title,'切换回宽屏窗口');
});