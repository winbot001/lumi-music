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
   7. 宽屏舞台：沉浸舞台按钮回到舞台网格内、无同步歌词不再占 116px 空高。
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
  assert.match(NARROW_CSS, /\.now-stage-tools\s*\{[^}]*margin-bottom:\s*10px;/s);
  const canvasBody = ruleBody(NARROW_CSS, '.vinyl-radial-canvas');
  assert.ok(canvasBody !== null, '窄屏必须有 .vinyl-radial-canvas 覆盖');
  assert.match(canvasBody, /width:\s*268px;/);
  assert.match(canvasBody, /height:\s*268px;/);
});

test('窄屏正在播放: 底部为播放栏留出 112px 且收紧竖向间距', () => {
  assert.match(NARROW_CSS, /\.content\s*\{[^}]*padding:\s*14px 16px 112px;/s);
  assert.match(NARROW_CSS, /\.stage-grid\s*\{[^}]*gap:\s*12px;/s);
  assert.match(NARROW_CSS, /\.stage-meta-panel\s*\{[^}]*gap:\s*10px;/s);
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

// ---------------------------------------------------------------- 4. 歌词按钮居中

test('图 3: 桌面歌词 / 锁定按钮在宽屏与窄屏都居中', () => {
  const base = ruleBody(CSS, '.stage-lyrics-actions');
  assert.ok(base !== null);
  assert.match(base, /justify-content:\s*center/);
  assert.match(base, /width:\s*100%/);
  const narrow = ruleBody(NARROW_CSS, '.stage-lyrics-actions');
  assert.ok(narrow !== null, '窄屏必须显式声明 .stage-lyrics-actions 居中');
  assert.match(narrow, /justify-content:\s*center/);
  assert.match(narrow, /width:\s*100%/);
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
  assert.match(APP_JS, /\$\{entry\.count\} 次/);
  assert.match(APP_JS, /toggleTrackLike\(t\); \}/);
  // 红心为空但常听有数据时，不再显示空占位图
  assert.match(APP_JS, /items\.length === 0 && frequent\.length === 0/);
  // 记忆快照里直接取 topTracks
  assert.match(APP_JS, /syncFrequentTopTracks\(memoryPanel\.data\.topTracks\)/);
});

// ---------------------------------------------------------------- 7. 宽屏舞台布局

test('宽屏舞台: 「沉浸舞台」工具行回到文档流并与 .stage-grid 同宽', () => {
  const tools = ruleBody(CSS, '.now-stage-tools');
  assert.ok(tools !== null, 'styles.css 必须还有 .now-stage-tools 基础规则');
  assert.doesNotMatch(tools, /position:\s*absolute/, '不能再绝对定位到 .view-now 右上角');
  assert.match(tools, /position:\s*static/, '工具行应作为普通行参与 .view-now 的列布局');
  assert.match(tools, /width:\s*100%/);
  assert.match(tools, /max-width:\s*900px/, '必须与 .stage-grid 共享 900px 内容宽度');
  assert.match(tools, /margin:\s*0 auto/, '必须以 auto 外边距与 .stage-grid 同轴居中');
  assert.match(tools, /justify-content:\s*flex-end/, '胶囊按钮右缘对齐舞台内容右边界');

  const grid = ruleBody(CSS, '.stage-grid');
  assert.ok(grid !== null);
  assert.match(grid, /max-width:\s*900px/);
  assert.match(grid, /width:\s*100%/);
  assert.match(grid, /margin:\s*0 auto/);
  assert.match(grid, /align-items:\s*center/, '右列与左侧黑胶 / 封面保持垂直居中');

  // 结构上工具行是 .view-now 的普通子项，且排在 .stage-grid 之前。
  const toolsIndex = HTML.indexOf('class="now-stage-tools"');
  const gridIndex = HTML.indexOf('class="stage-grid"');
  const viewNowIndex = HTML.indexOf('class="view view-now active"');
  assert.ok(viewNowIndex >= 0 && toolsIndex > viewNowIndex, '.now-stage-tools 必须在 .view-now 内');
  assert.ok(gridIndex > toolsIndex, '.stage-grid 紧跟工具行');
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
  assert.match(body, /gap:\s*14px/);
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
  assert.match(content, /padding:\s*22px 26px 96px/, '宽屏底部 96px 是给 .player-dock 留位，必须保留');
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

test('窄屏舞台: 工具行保持 static + 居中，不回退绝对定位', () => {
  const narrow = ruleBody(NARROW_CSS, '.now-stage-tools');
  assert.ok(narrow !== null, '窄屏必须有 .now-stage-tools 覆盖');
  assert.doesNotMatch(narrow, /position:\s*absolute/);
  assert.match(narrow, /position:\s*static/);
  assert.match(narrow, /justify-content:\s*center/);
  assert.match(narrow, /margin-bottom:\s*10px/);
});

test('宽屏舞台: 右列保持弹性列布局，不写死高度以自然收缩', () => {
  const panel = ruleBody(CSS, '.stage-meta-panel');
  assert.ok(panel !== null);
  assert.match(panel, /display:\s*flex/);
  assert.match(panel, /flex-direction:\s*column/);
  assert.match(panel, /gap:\s*16px/);
  assert.doesNotMatch(panel, /(^|[;{]\s*)(min-|max-)?height\s*:/, '右列不能写死高度');
});
