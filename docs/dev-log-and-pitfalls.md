# Lumi Music 开发日志与踩坑记录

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