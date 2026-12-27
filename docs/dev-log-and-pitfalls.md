# Lumi Music 开发日志与踩坑记录

## 2026-12-27 · Lumi Music 2.1.0 Motion

[本轮完整记录](2.1-motion.md) 涵盖八项动效、练功视频透明通道重制、随机木鱼与手动操作的优先级、Friction 原生工程、测试和解压验收。

## 早期版本记录

> 记录范围：2026-12-06 macOS 宽屏方案 A 重构、1:1 HTML 演示视觉还原、音频频谱与交互调优，以及桌面宠物联动保留。

---

## 一、开发日志

### 1. 方案设计对比（HTML 交互原型）
- 产出双方案对比原型：[preview/macos-ui-comparison.html](../preview/macos-ui-comparison.html)、[preview/demo.css](../preview/demo.css)、[preview/demo.js](../preview/demo.js)。
  - **方案 A（选定）**：macOS 宽屏沉浸桌面布局（224px 毛玻璃左侧栏 + 统一顶栏 + 主舞台 + 右侧待播队列抽屉 + 底部悬浮玻璃 Dock），兼顾大曲库浏览与桌面宠物伴随。
  - **方案 B（备选）**：紧凑黑胶双栏工作台。
- 明确硬约束：**桌面宠物系统（`renderer/pet.html` / `renderer/pet.css` / `renderer/pet.js` 与 `player:beat` 独立 33ms 节拍推送）保持完整融合，不破坏既有能力**。

### 2. 核心架构与功能落地
- **主进程与桥接**（[main.js](../main.js)、[preload.js](../preload.js)）
  - 升级默认窗口尺寸为宽屏桌面比例（`1080×700`，`uiLayoutVersion: 2`），新增 `win:toggle-compact` 支持宽屏与紧凑迷你窗一键切换。
  - 新增 `lyrics:read` IPC 与 `window.lumi.readLyrics(path)`，读取本地音频同目录同名 `.lrc` 歌词文件（支持 UTF-8 / GBK 自动回退与 512KB 上限保护）。
  - 彻底修复 Windows 125%/150% DPI 下按住拖动窗口持续放大的回归问题。
- **主界面与交互系统**（[renderer/index.html](../renderer/index.html)、[renderer/styles.css](../renderer/styles.css)、[renderer/app.js](../renderer/app.js)）
  - **侧栏与桌宠融合**：保留红黄绿窗口控制与「探索」四视图（正在播放 / 资料库 / 我喜欢的 / 在线音乐），底部内嵌「桌面宠物 Lumi」融合状态卡，同步展示节拍联动状态并支持一键切换专注桌宠模式。
  - **主舞台（正在播放）**：支持「3D 悬停封面 / 黑胶唱盘」双视觉切换、真实 WebAudio 44 柱频谱与黑胶外圈 64 射线频波、顶部真实音频格式胶囊（自动识别 FLAC / WAV / DSD / MP3 / AAC / 在线试听），以及 5 行实时滚动 `.lrc` 歌词区（支持点击任意歌词行跳转进度，无 `.lrc` 时展示简洁曲目排版）。
  - **8 套精选皮肤与自动封面**：内置 8 套与演示完全一致的主题皮肤（午夜松绿、落日橘红、冰川极光、苔藓黄铜、涩谷雨青、红霞海岸、北极星蓝、午夜森绿），支持「跟随切歌自动换肤」与手动锁定；无内嵌封面的本地曲目自动生成对应几何艺术专辑封面，彻底解决资料库无封面问题。
  - **资料库与高频工具**：支持「专辑封面墙 / 虚拟化高密度列表」双视图切换；资料库页面保持清爽无底部播放条遮挡；全局 `Ctrl+K` Spotlight 命令面板支持搜曲库、切视图、切皮肤、切黑胶与召唤桌宠；支持右侧待播队列抽屉与全屏沉浸舞台。
  - **设置抽屉整合**：将合并后的唯一「导入本地音乐」、危险操作「清空资料库」以及「8 套配色皮肤色盘」统一收进右侧设置抽屉，外层主界面保持克制零冗余。
- **前置桌宠与工具改进（同工作区保留）**
  - [renderer/pet.js](../renderer/pet.js)：单击响应窗口优化为 210ms（慢速双击自动回滚播放状态，兼顾跟手与双击打开主窗），指针命中改用动态 `scene.getBoundingClientRect()` 适配缩放。
  - [renderer/color-utils.js](../renderer/color-utils.js) & [tests/color-utils.test.js](../tests/color-utils.test.js)：WCAG 按钮可读性与透明封面色采样单测保障。

### 3. 1:1 视觉精修迭代（三轮目视对齐）
- **第 1 轮**：移除顶栏 `切歌换肤` 文字胶囊、侧栏重复 `本地曲库` 导入区、主舞台 3 个堆叠方块按钮，替换为 1:1 歌词区；统一暗色玻璃格式胶囊、底部纯白圆形播放键、`[♥][⏮][▶][⏭][模式]` 对称排布与无 `%` 纯白音量条。
- **第 2 轮**：对齐侧栏与主舞台底色消除色差；隐藏资料库页底部播放条与多余搜索/导入按钮；将调色板、导入与清空全部收入设置抽屉；黑胶外圈频波几何参数对齐演示（340×340、`baseR=132`、`2.4px` 圆头纤细射线）。
- **第 3 轮**：解决真实高响度音频播放时外圈射线几乎等长的问题，重构频谱动态底噪扣除、无重叠分箱与波峰波谷对比度拉伸算法。

### 4. 全系统性能优化、独立设置页与 Windows 弹簧切窗
- **长列表全链路虚拟化**（[renderer/app.js](../renderer/app.js)、[renderer/styles.css](../renderer/styles.css)）：针对 1,100+ 首真实曲库，将资料库专辑封面墙（`#libGrid`）、资料库高密度列表（`#libList`）与右侧待播队列（`#queueList`）全部升级为视口虚拟滚动，仅挂载约 20~35 个可见节点；队列关闭时不重建 DOM，切歌仅原地同步可见项高亮。
- **GPU 与帧预算减负**：`setAmbientCover()` 改为 `180×120` 离屏 Canvas 预模糊 + 32 项 LRU 缓存，移除全窗实时 `filter: blur(74px)` 与卡片徽章 `backdrop-filter`；频谱循环加入 `isVisualizerVisible()` 门控，切离正在播放页且非沉浸模式或窗口变形期间自动停帧。
- **独立完整设置页**（[renderer/index.html](../renderer/index.html)）：用全页 macOS 风格设置视图取代局促的 288px 右侧抽屉，集中收纳 8 套配色皮肤（4×2 网格 + 跟随切歌）、主舞台默认视觉、导入/清空曲库、播放模式、定位/分享歌曲、宽屏/迷你窗切换、桌面宠物入口与快捷键速查；左侧栏保持原始 4 项零重复，统一由顶栏右上角设置图标进入、点击「完成」或再点图标返回。
- **待播队列与宽屏/迷你窗弹簧过渡统一**（[main.js](../main.js)、[renderer/styles.css](../renderer/styles.css)、[renderer/app.js](../renderer/app.js)）：待播队列在宽屏与迷你窗统一为右侧 GPU `translate3d` 滑出浮层 + 遮罩，不再挤压主舞台；主进程 `win:toggle-compact` 实现 `380ms` 精确 `cubic-bezier(0.22, 1, 0.36, 1)` 中心锚定弹簧窗口变形，与渲染层侧栏收起/滑入、封面尺寸弹簧缩放协同，还原 HTML 演示的聚拢与展开手感。

---

## 二、踩坑记录与根因复盘

### 坑 1：Windows 125%/150% DPI 下按住窗口拖动导致窗口无限放大
- **现象**：按住标题栏拖动或轻微晃动鼠标时，窗口宽高持续自动变大。
- **根因**：在 Windows 非整数 DPI 缩放（如 125%、150%）下，Electron 通过 JS `pointermove` 轮询调用 `setPosition` / `setBounds` 时，物理像素与逻辑 DIP 之间反复四舍五入，导致 `getBounds()` 每次读回的值比上次多 1~2px，循环累加使窗口越拖越大。
- **解决**：
  1. 标题栏 `.titlebar` 与侧栏顶部 `.sidebar-head` 改用原生 CSS `-webkit-app-region: drag`（交互按钮显式标 `no-drag`），彻底绕开 JS 拖动轮询。
  2. 主进程 `applyWindowDrag` / `applyWindowResize` 增加光标位置变化守卫，并锁定拖动过程中的宽高尺寸。

### 坑 2：侧栏与主播放区背景存在明显色差（偏亮、偏青蓝）
- **现象**：同一套皮肤下，Electron 实机界面比 HTML 演示发亮偏蓝，侧栏毛玻璃不够深邃沉稳。
- **根因**：
  1. 早期 `.ambient` 使用了不透明线性渐变叠加 `82%` / `72%` 高饱和径向渐变光斑，完全遮死了下层的 `.ambient-cover` 模糊封面，同时把 `--c1` 直接打在侧栏背后。
  2. 侧栏选中态 `.tab.active` 和桌宠图标使用了 `--accent`（暗色 `c2`）而非 `--accent-bright`（亮色 `c3`），导致高亮偏暗绿/偏灰。
- **解决**：
  - 1:1 复刻演示的背景叠加层级：`.app { background: #131519 }` -> `.ambient-cover`（`blur(74px) saturate(1.55) brightness(0.58)`，`opacity: 1`）-> 半透明 `.ambient` wash（`44% --c1` 到 `rgba(11,13,17,0.84)` 到 `32% --c2`），移除冗余 `.ambient-tint` 与 `.grain`。
  - `--glass-sidebar` 统一为 `rgba(16, 18, 22, 0.48)`，选中高亮统一基于 `--accent-bright` 做 `22%~26%` `color-mix`。
  - `setAmbientCover` 针对已缓存的 `data:` URL 增加 `el.complete && el.naturalWidth > 0` 立即补加 `.ready`，避免缓存封面不触发 `onload` 而黑底。

### 坑 3：真实音频播放时，黑胶外圈频波变成「一圈几乎等长的太阳光线」
- **现象**：静态预览看似正常，但播放高响度流行/演唱会 MP3 时，64 根射线全顶到接近最大长度（24~27px），没有波峰波谷起伏；此前加的 `shadowBlur` 与 `-52px` 大画布还会碰到底部 `3D 封面 / 黑胶唱盘` 切换胶囊。
- **根因**：
  1. 现代流行/现场录音全频段能量普遍集中在 `-55dB ~ -18dB`，线性增益 `gain = 0.94 / rollingSpecPeak` 会把 90% 的频条一起推到 `0.85~1.0` 天花板。
  2. 原先 `Math.floor(1 * Math.pow(340, i / 44))` 对数分箱在前 10 多根柱子出现严重下标重复，相邻射线读的是同一批低频 bin。
- **解决**：
  - 画布与样式 1:1 对齐演示（`340×340`、`inset: -26px`、`baseR = 132`、`lineWidth = 2.4`、去掉厚重光晕和 `shadowBlur`）。
  - 采样端改用单调递增的无重叠分箱，按每帧 18% 分位动态扣除底噪 `rollingSpecFloor` 并做 `1.75` 次幂对比度拉伸，同时保留真实能量门限（静音即回落）与 `discPulse` 重低音联动，再叠加与演示一致的 `0.42` 空间波调制，实测高响度音频下外圈稳定呈现 `8.8px ~ 27px` 错落节奏。

### 坑 4：1000+ 首曲库滚动时把底部 Dock 和侧栏桌宠卡片顶出视口
- **现象**：曲库条目较多时，整个窗口被撑高，底部播放栏和左下角桌宠卡片消失在屏幕外。
- **根因**：CSS Grid 轨道默认 `minmax(auto, 1fr)`，子容器未设置 `min-height: 0` 时会被内部内容撑开，导致滚动作用于整页而非 `.content`。
- **解决**：`.app-shell` 显式锁定 `height: 100vh; grid-template-rows: minmax(0, 1fr); overflow: hidden;`，`.sidebar`、`.main-col`、`.queue-panel` 全部补齐 `min-height: 0; overflow: hidden;`，确保滚动严格局限在 `.content` 内部。

### 坑 5：HTML 删除冗余控件后遗留 JS 空指针
- **现象**：精简顶栏和主舞台按钮（如 `#btnStageLike`、`#btnSideFolder`、`#libSearch`、`#btnSkinPicker`）后，若 `app.js` 仍存在直接 `.onclick =` 或 `.value` 访问，会在初始化阶段抛 `TypeError` 中断后续事件绑定。
- **解决**：每次删减 DOM 后先用 `rg` 全量扫描对应 ID，彻底清理或改用可选链保护，再通过无头 Electron 启动确认 stderr 零报错。

### 坑 6：Windows 下 Electron 单实例锁与无头截图验证陷阱
- **现象**：前台已有 LumiMusic 运行时直接执行 `electron . --snapshot`，进程会在 0.2s 内被 `requestSingleInstanceLock()` 静默退出；且 Windows GUI 进程在 PowerShell 中直接调用会立即返回，导致误判截图未生成或读到旧图。
- **解决**：
  - 无头截图必须传独立 `--user-data-dir` 绕开主实例锁，并用 `Start-Process -PassThru -RedirectStandardOutput -RedirectStandardError` + `WaitForExit` 同步等待退出码与日志。
  - 核对截图时必须检查 `LastWriteTime` 并通过图像查看逐张人工目视验收。
  - 重启前台实例时严格按命令行正则（`electron\.exe"\s+\.\s*$`）筛选 LumiMusic，不误杀其他 Electron 应用。

### 坑 7：视觉克制与「1:1 还原」的边界
- **教训**：早期在顶栏和资料库额外加了「切歌换肤」文字按钮、外置调色板图标、重复的「导入 / + 文件 / 清空」按钮以及主舞台三个方块操作键，反而破坏了 macOS 演示的通透感与视觉重心。
- **原则**：高频核心动作（播放、切歌、搜曲 `Ctrl+K`、切视图、切黑胶）保留在主视线内；低频管理操作（导入曲库、清空曲库、手动选 8 色皮肤）统一收纳在设置抽屉；资料库页隐藏底部播放条，把空间完全让给专辑封面墙。

---

### 坑 8：千首曲库下 DOM 爆炸、全屏实时高斯模糊与交互状态割裂
- **现象**：导入 1,100+ 首本地曲库后，展开待播队列、切换资料库封面墙、切歌或切换宽屏/迷你窗时出现明显掉帧和卡顿；同时宽屏下待播队列挤压主舞台、窄窗下改为浮层，设置面板仅藏在右上角小图标的 288px 抽屉里，交互口径不统一。
- **根因**：
  1. `renderQueuePanel()` 与 `renderLibraryGrid()` 每次全量重建 1,100+ 条 DOM（超过 1.3 万个节点），且 `syncActiveRows()` 在队列关闭时也无条件重建整份队列；`#libList` 嵌套在 `min-height: 100%` 的 `.view` 中导致虚拟列表容器被撑高而失效。
  2. 全窗 `.ambient-cover` 实时 `filter: blur(74px)`、`.app-shell` 的 `transition: grid-template-columns` 以及卡片上大量 `backdrop-filter` 叠加，导致每次抽屉滑出或切窗触发全屏回流与重绘。
  3. 切到资料库/设置页后，隐藏的频谱 Canvas 仍在 60fps 持续做 FFT 采样和重绘。
- **解决**：
  - **全链路虚拟化**：资料库封面墙（`#libGrid`）、资料库曲目表（`#libList`，统一由 `.content` 驱动视口）与待播队列（`#queueList`）全部改为视口虚拟滚动，仅挂载约 20~35 个可见节点；队列收起时不构建 DOM，切歌时仅原地更新可见项的 `.current` 状态。
  - **渲染减负**：`setAmbientCover()` 改为 180×120 离屏 Canvas 预模糊并 LRU 缓存（最多 32 项），移除全窗实时 `filter: blur(74px)` 与卡片 `backdrop-filter`；频谱循环增加 `isVisualizerVisible()` 门控，切离正在播放页且非沉浸模式时自动停帧。
  - **交互与设置页统一**：待播队列统一为宽屏/迷你窗一致的 GPU `translate3d` 右侧滑出层（零主舞台挤压回流）；将原先局促的 288px 设置抽屉升级为独立全页 **设置视图**，左侧栏维持原始 4 项不重复，由右上角设置图标一键切入（页内提供「完成」返回），集中收纳 8 套配色皮肤、默认舞台视觉、导入/清空曲库、播控模式、窗口/桌宠切换与快捷键速查。

### 坑 9：Windows 下 Electron `setBounds(bounds, true)` 忽略动画参数导致切窗无过渡
- **现象**：点击切换宽屏 / 紧凑迷你窗时，窗口直接一帧跳变，缺少 HTML 演示中如弹簧般自然聚拢与展开的中间过渡。
- **根因**：Electron 的 `BrowserWindow.setBounds(bounds, animate)` 第二个参数 `animate` 仅在 macOS 原生生效，Windows 下会被完全忽略；而若简单轮询 `getBounds()` 累加修改坐标，又会在 Windows 125%/150% DPI 下引发像素漂移，且中间每帧若触发虚拟列表重排与频谱重绘会造成严重掉帧。
- **解决**：
  1. 在 [main.js](../main.js) 实现 `easeSpringBezier(t)`（5 轮牛顿迭代精确求解 `cubic-bezier(0.22, 1, 0.36, 1)`，与 CSS `--ease-spring` 一致）和 `animateWindowBounds()`（`380ms`、`12ms` 节拍、以窗口水平中心 `cx` 为锚点对称聚拢/展开）。每帧严格基于起止坐标 `(from, to)` 计算整数边界并跳过重复帧，彻底杜绝高 DPI 滚雪球漂移；动画期间屏蔽 `resize`/`move` 落盘，快速连点支持中途丝滑反向。
  2. 在 [renderer/app.js](../renderer/app.js) 与 [renderer/styles.css](../renderer/styles.css) 联动 `morph-to-compact` / `morph-to-wide` 状态：窗口聚拢时侧栏同步收缩淡出、展开时侧栏弹簧滑入，封面与黑胶盘同步尺寸过渡，同时在 `isMorphing` 期间暂停频谱 rAF 与 `ResizeObserver` 虚拟网格重排，落位瞬间统一刷新，兼顾丝滑与零卡顿。

## 三、标准验证命令

```powershell
# 1. 语法检查
node --check main.js
node --check preload.js
node --check renderer/app.js

# 2. 单元测试
node --test tests/color-utils.test.js tests/text-repair.test.js

# 3. 独立数据目录无头截图验证（不影响前台实例）
Start-Process -FilePath "F:\VS_t\winbots-completion\apps\desktop\node_modules\electron\dist\electron.exe" `
  -ArgumentList @(".", "--snapshot", "--user-data-dir=F:\VS_t\LumiMusic\.agent-progress\snap-verify") `
  -WorkingDirectory "F:\VS_t\LumiMusic" -Wait -WindowStyle Hidden
```
