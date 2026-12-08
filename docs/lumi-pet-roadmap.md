# LumiMusic 桌宠鲜活度与能力提升可执行路线图

> 版本：v1.0
> 日期：2026-12-08
> 代码基线：`master@000d802`（已含 Phase 1 动作表现状态库 v1、反重复导演器、手臂零穿模与眼部高光修复）
> 定位衔接：承接 `docs/complete-pet-proposal-v2.md`（机器人伙伴方向），将 57 项远期目标收敛为**按周可交付、可多 worker 并行、每次改动都能直观看到体感变化**的工程路线图。

---

## 一、现状诊断与总目标

### 1.1 代码实测现状（截至 `master@000d802`）

| 能力域 | 已落地能力 | 代码位置 | 当前主要缺口 |
|---|---|---|---|
| **表演与状态库** | 12 Stance / 5 Track / 16 Mood / 10 Sequence / 28 Atom；反重复导演（60~120s LRU + 标签互斥 + 参数微变 + 30% 呼吸空档）；肩臂协同零穿模（`ARM_LIMITS`）；4 条互质微动；`--pet-preview` 调试栏 | `renderer/pet-motion-library.js`、`renderer/pet-director.js`、`renderer/pet-motion.js`、`renderer/pet.css`、`renderer/pet.html` | 面罩 `#visorClip`（`pet.html:95, 187`）清醒与听歌态闲置；音频仅推瞬时 `strength` 未驱动听歌分档；无部位级热区与拖拽惯性 |
| **视线与交互** | 鼠标跟随 + NEAR/FAR 迟滞 + 2 分钟入睡；单击播/停、双击开窗、拖拽、右键、连戳过热触发 `sulky` | `renderer/pet.js:243, 456, 524` | 视线匀速无 saccade 与凝视回避；`insideBody()` 单一布尔热区；无长按、无滚轮控音 |
| **交流（嘴）** | 切歌歌名气泡 + 6 条硬编码悬停文案 | `renderer/pet.js:162, 524`、`renderer/pet.html:23-26` | 无场景台词、无配额与冷却、无气泡动画与灯光口型、无主动开口 |
| **记忆（脑子）** | 无持久化记忆，`state` 全为瞬时内存值 | `renderer/pet.js` | 每次启动清零，无偏好统计、无次日引用、无深夜作息弧线 |
| **常驻与实用能力（手）** | 透明置顶、托盘基础菜单、单实例、`state.json` | `main.js:551, 1001, 1051`、`renderer/app.js:112, 728` | 无 `globalShortcut`、无 `setLoginItemSettings`、无 `Notification`、无 `powerMonitor`、无番茄钟、无独立桌面歌词窗 |

### 1.2 总验收线（完成后对比）

| 指标 | Phase 1 后现状 | 目标（Phase 2~6 完成后） |
|---|---|---|
| 能顶替一个小窗口的实用功能 | 0 个 | ≥ 2 个核心（番茄钟 + 全局播放控制），Phase 7 补齐桌面歌词 |
| 主动开口频率 | 0 次/天 | 5~8 次/天（事件驱动 + 每小时 ≤1、每日 ≤8 配额、专注期静默） |
| 记忆连续性 | 重启清零 | 本地 `pet-memory.json` 持久化，至少 1 处次日开机引用且可查看/清空 |
| 静音录屏可辨识度 | 可分辨 12 姿态与基础情绪 | 能一眼分辨“听慢歌/听嗨/说话中/专注中/被打扰/困了/闹别扭” |
| 性能红线（守住 `a8260d4`） | 睡眠/隐藏态低 CPU | 新增动画严格 compositor-only（`transform`/`opacity`），空闲 CPU 不回升 |

---

## 二、总体依赖图与并行分工

```text
[Phase 1 ✅ 已合入 master@000d802]
动作状态库 v1 + 反重复导演 + 手臂零穿模 + 眼部高光修复 + 调试栏
        │
        ├──▶ [Phase 2 · A 线] 表演深化（面罩微屏 + 音频能量联动 + 视线回避 + 部位热区 + 拖拽惯性）
        ├──▶ [Phase 3 · C 线] 嘴与人味（200+ 本地台词 + 选句配额引擎 + 气泡升级 + 灯光口型）
        └──▶ [Phase 4 · B 线] 手与常驻（全局快捷键 + 开机自启 + 托盘补齐 + 系统通知）
                    │
                    ▼（依赖 Phase 1 + 3 + 4）
             [Phase 5 · B+C 线] 番茄钟 / 专注模式（计时内核 + 桌宠全程表演联动）
                    │
                    ▼（依赖 Phase 3）
             [Phase 6 · C 线] 本地最小记忆 + 次日引用 + 关系度 + 深夜作息氛围
                    │
                    ▼（按验证结果开启）
             [Phase 7 · 差异化与后置] 桌面歌词窗 + 滚轮控音 + powerMonitor 抑制 → LLM/TTS
```

### 三条并行泳道（最小化文件冲突）
- **A 线（渲染与表现层）**：`renderer/pet.html`、`renderer/pet.css`、`renderer/pet-motion*.js`、`renderer/pet.js`、`renderer/app.js`（节拍段）
- **B 线（主进程与系统能力层）**：`main.js`、`preload.js`、`lib/focus.js`、`renderer/index.html`（设置区）
- **C 线（台词、配额与记忆引擎）**：`renderer/pet-lines.js`、`renderer/pet-speech.js`、`lib/pet-memory.js`、`tests/`

> **并行前唯一同步点**：先锁定本文第五节的 3 个轻量接口契约（`player:beat` 扩展字段、`window.lumiSpeech` API、`pet-memory.json` 结构），Phase 2 / 3 / 4 即可同时起 worker 推进。

---

## 三、分阶段可执行任务清单

### Phase 1 · 动作表现状态库 v1 与手臂穿模根治（✅ 已完成）
- **状态**：已合入 `master@000d802`（提交 `e64af14` + `000d802`），全量单测 `20/20` 通过。
- **成果**：`#shoulderRigL/R` 与 `(88,179)/(192,179)` 轴心对齐、`ARM_LIMITS` 包络零穿模、`.eye-bar` 眼条与高光同组变换、12 Stance / 5 Track / 16 Mood / 10 Sequence / 28 Atom、`renderer/pet-director.js`、`npm run pet:preview` 调试栏。

---

### Phase 2 · 表演深化与手感升级（中低成本 · 2~3 天 · A 线）

#### P2-1 面罩微屏幕图层（Visor Mini-Display）
- **依据与落点**：`renderer/pet.html:95, 187`（已有 `#visorClip` 与 `.matrix-screen`）、`renderer/pet.css`、`renderer/pet-motion.js`
- **具体改动**：
  1. 在 `#visorClip` 内新增轻量 SVG 分组 `.visor-display`，不引入 `feGaussianBlur` 等高耗滤镜；
  2. 提供 5 套与 Stance/状态绑定的图形模式：
     - `eq`：5 根竖向均衡器柱（`vibe_chill/groove/hype` 时随节拍缩放 `scaleY`）；
     - `wave`：声波律动条（Phase 3 说话期间点亮）；
     - `radar`：水平扫描线（`curious_scan` / `signal_hunt`）；
     - `ring`：专注/充能进度环（`focus_quiet` / 摸胸口）；
     - `glyph`：特殊符号覆盖（星星眼、晕眩螺旋、弯月）。
  3. 仅在对应状态激活，睡眠/隐藏/`prefers-reduced-motion` 下全停。
- **验收**：调试栏可切换 5 种面罩模式并截图验收；`--snapshot` 回归正常；空闲 CPU 无回升。

#### P2-2 音频能量滑动窗口与听歌分档自动联动
- **依据与落点**：`renderer/app.js:112-123`（`detectBeat()` 与 `publishBeat`）、`main.js:1001-1003`、`renderer/pet.js`、`renderer/pet-motion.js`
- **具体改动**：
  1. 在 `app.js` 的 `detectBeat()` 内维护最近 8 拍能量窗口，计算 `energyAvg` 与高能持续计数，输出分档 `tier: 'chill' | 'groove' | 'hype'`；
  2. `player:beat` 兼容原有 `{ at, strength }`，扩展为 `{ at, strength, energyAvg, tier }`；
  3. `pet-motion.js` 接收 `tier` 后自动在 `vibe_chill / vibe_groove / vibe_hype` 之间平滑切换，切档带 **≥4s 防抖冷却**，避免频繁来回跳变。
- **验收**：单测覆盖能量分档与防抖逻辑；实际播放慢歌与强鼓点曲目时桌宠自动切换对应 Stance 且不抖动。

#### P2-3 视线 Saccade、凝视回避与部位级触摸热区
- **依据与落点**：`renderer/pet.js:243`（`updateEyes`）、`renderer/pet.js:456`（`insideBody`）、`renderer/pet-motion.js`
- **具体改动**：
  1. **视线微跳与凝视回避**：将眼珠跟踪从纯连续跟随升级为“微跳（saccade）+ 短停顿”；当光标停留在宠物附近且几乎静止超过 5 秒时，触发 `caught_staring`（对视 → 移开 → 半秒后偷瞄），带 45s 冷却；
  2. **5 部位独立热区**：基于 SVG 局部坐标系拆分 `hitPart(local)` 返回 `'antenna' | 'head' | 'face' | 'core' | 'arm' | 'body'`：
     - 摸头（`head` 轻划/悬停）：眯眼开心 + 天线舒缓摆动；
     - 戳天线（`antenna`）：惊跳抖动 + `antennaFlick`；
     - 按胸口核心（`core`）：核心灯渐亮按心跳脉动；
     - 摸手臂（`arm`）：轻轻回摆；
  3. **长按输入（>550ms 未移动）**：触发小幅挣扎 + 委屈表情，松手后长舒一口气；严格与单击（210ms）、双击、拖拽（移动 >5px）互斥，不误触播放控制。
- **验收**：新增热区坐标与交互状态机单测；Electron 实测 5 部位反馈清晰且单击播停 / 双击开窗 / 拖拽零回归。

#### P2-4 拖拽松手惯性与边缘轻弹
- **依据与落点**：`main.js:1051`（`pet:drag-end`）、`renderer/pet.js`
- **具体改动**：
  1. 拖拽采样最近 80ms 位移计算释放速度 `(vx, vy)`；
  2. `petDragEnd` 按阻尼衰减滑行最多 220ms，碰到多显示器当前 `workArea` 边界时做轻微回弹并严守不越界；
  3. 释放速度超过阈值时通知渲染层触发 `dizzy` 表情（2 秒后自动恢复）。
- **验收**：多屏/混合 DPI 边界钳制单测通过；慢拖稳停、快甩触发眩晕且不跑出屏幕。

---

### Phase 3 · 嘴：本地台词引擎、气泡升级与灯光说话（低成本高回报 · 2~3 天 · C 线）

#### P3-1 200+ 条场景化本地台词库
- **落点**：新建 `renderer/pet-lines.js`（同时兼容浏览器全局与 Node `module.exports`）、新增 `tests/pet-lines.test.js`
- **具体改动**：
  - 按机器人伙伴口吻（短句、自然、克制、不客服腔）编写 ≥200 条台词，覆盖 9 类场景：
    1. 开机问候（清晨/上午/下午/傍晚/深夜）
    2. 首次播放 / 切歌评价（带 `{title}` / `{artist}` 槽位）
    3. 连续切歌 ≥3 次（“还没挑到顺耳的？”）
    4. 连听满 1h / 2h（轻提醒喝水伸懒腰）
    5. 深夜仍在听歌（23:00~04:00 低声关怀）
    6. 长时间无互动被唤醒
    7. 部位触摸反馈（摸头/戳天线/按胸口/长按松手）
    8. 连戳过热进 `sulky` 冷处理
    9. 专注模式开始 / 剩 5 分钟 / 结束庆祝（为 Phase 5 预留）
  - 角色显示名统一读 `displayName`（对齐 `complete-pet-proposal-v2.md` RB-01，不硬编码死角色名）。
- **验收**：单测校验总条数 ≥200、每个场景 ≥15 条、所有模板槽位均有安全兜底值（无 `undefined` 泄漏）。

#### P3-2 选句与配额引擎（Director 同源设计）
- **落点**：新建 `renderer/pet-speech.js`、新增 `tests/pet-speech.test.js`
- **具体改动**：
  1. 区分两类发言：**被动互动回应**（用户戳/摸/切歌触发，走短冷却防刷屏）与**主动开口**（定时/事件触发，严格受 **每小时 ≤1 条、每日 ≤8 条** 配额管控）；
  2. 60 分钟 LRU 去重，禁止相邻两句重复；
  3. 统一门控开关：`enabled`（设置页一键开关，方便 A/B）、`suppressProactive`（专注/免打扰期自动静默）、`quietHours`（深夜降频）；
  4. 每次发言附带 `{ id, scene, reason, text, mood, actionHint }`，写入最近 20 条内存日志以便排查“为什么现在说话”。
- **验收**：单测覆盖小时/日配额、LRU 去重、专注静默、槽位渲染与 `reason` 可追溯性。

#### P3-3 气泡与“灯光口型”升级
- **依据与落点**：`renderer/pet.html:23-28`、`renderer/pet.css`、`renderer/pet.js:162, 524`
- **具体改动**：
  1. 气泡支持打字机逐字出现（支持跳过/即时替换）、12~24 字自动优雅折行、前置情绪小点色温同步、说完按字数动态停留 2.5~5s 后柔和收起；
  2. 可选 1 个轻量快捷按钮（如深夜提醒附“休息 5 分钟”，点击通过 IPC 响应；无按钮时保持完全点击穿透）；
  3. **无 TTS 时的“说话表现”**：说话期间同步点亮胸口核心律动 + 面罩声波条（若 P2-1 已合入）+ 轻微点头节奏，静音状态下旁人也能一眼看出“它在说话”。
- **验收**：气泡不遮挡机器人头部、不超出 `260×236` 正式窗口边界；Electron 截图验证长短句与带按钮态排版。

---

### Phase 4 · 手（一）：全局控制与常驻体验（低成本 · 1~2 天 · B 线）

#### P4-1 全局快捷键
- **落点**：`main.js`、`preload.js`、`renderer/index.html`、`renderer/app.js`
- **具体改动**：
  1. 在 `main.js` 接入 `globalShortcut`：
     - `CommandOrControl+Alt+Space`：播放 / 暂停
     - `CommandOrControl+Alt+Left` / `Right`：上一首 / 下一首
     - `CommandOrControl+Alt+H`：显隐桌宠
  2. 注册失败（被其他软件占用）时优雅降级并向设置页返回占用状态，绝不抛出未捕获异常；`will-quit` 时统一 `unregisterAll()`；
  3. 播放器设置页展示快捷键开关与生效状态，数据持久化到 `state.json`。
- **验收**：播放器最小化进托盘且焦点在其他应用时快捷键全部生效；退出干净注销。

#### P4-2 开机自启与托盘全功能补齐
- **落点**：`main.js`、`preload.js`、`renderer/index.html`
- **具体改动**：
  1. 设置页与托盘新增「开机自动启动」开关，接入 `app.setLoginItemSettings`（打包版生效，开发态给出提示避免污染注册表）；
  2. 托盘菜单补齐：「打开播放器」「播放/暂停」「下一首」「显示/隐藏桌宠」「免打扰/静默主动说话」「开机自启」「退出」（Phase 5 再挂入「开始/结束番茄钟」）。
- **验收**：设置开关写入 `state.json` 重启保持一致；托盘菜单各动作实测可用。

#### P4-3 系统通知（带免打扰门控）
- **落点**：`main.js`、`preload.js`、`renderer/index.html`
- **具体改动**：
  - 封装 `notify({ kind, title, body })` 走 Electron `Notification`，默认仅对“番茄钟结束”开启，“切歌通知”与“深夜休息提醒”在设置页独立开关，免打扰态全部静默。
- **验收**：主窗口最小化时能正常弹出通知，免打扰开启后 0 弹窗。

---

### Phase 5 · 手（二）：番茄钟 / 专注模式（中成本 · 2 天 · B+C 线，依赖 Phase 1 + 3 + 4）

#### P5-1 计时内核与断电持久化
- **落点**：新建 `lib/focus.js`、新增 `tests/focus.test.js`、`main.js`、`preload.js`
- **具体改动**：
  - 状态机：`idle | focusing | paused | breaking | completed`；默认 25 分钟专注 / 5 分钟休息（支持 15/25/45/60 自定义）；
  - 持久化 `userData/focus-state.json`（记录 `endAt` 时间戳），应用重启后自动恢复剩余时长或补发完成态；
  - 预留可选“专注期背景轻音乐 / 自动淡出音量”联动钩子。
- **验收**：单测覆盖暂停/继续/跨重启恢复/到期结算边界。

#### P5-2 桌宠全程表演联动
- **落点**：`renderer/pet.js`、`renderer/pet-motion.js`、`renderer/pet-speech.js`、`renderer/index.html`
- **具体改动**：
  - **开始专注**：切 `focus_quiet` 姿态、点亮面罩专注进度环、锁定 `speech.setSuppressProactive(true)` 保证 25 分钟零打扰、说一句开场短句；
  - **剩余 5 分钟**：无弹窗静默提示（轻轻抬头看一眼 + 进度环微闪）；
  - **专注结束**：触发 `proud_encore` 庆祝剧场 + 气泡祝贺 + 系统通知（P4-3）+ 解除主动静默。
- **验收**：完整跑通 1 轮短时长（如 10 秒测试模式）专注闭环，全程不开大窗也能通过桌宠看懂所处阶段。

---

### Phase 6 · 脑子：本地最小记忆、关系度与深夜作息（中低成本 · 2 天 · C 线，依赖 Phase 3）

#### P6-1 最小记忆存储与隐私透明
- **落点**：新建 `lib/pet-memory.js`、新增 `tests/pet-memory.test.js`、`main.js`、`preload.js`、`renderer/index.html`
- **具体改动**：
  - 全本地存储 `userData/pet-memory.json`（不出网、原子写入防损坏），只记轻量统计字段：
    - `firstSeenDate`、`seenDays`、`lastOpenDate`、`lastCloseHour`
    - `totalListenSec`、偏好歌手 Top5、偏好曲目 Top5
    - `pokeCountToday`、`focusCompletedTotal`
    - `affinity`（关系度 `0~100`，双向缓变，不制造“掉好感惩罚焦虑”）
  - 设置页新增「记忆与隐私」面板（对齐 `complete-pet-proposal-v2.md` PL-01/PL-04）：直观展示桌宠记住了什么，支持一键导出 JSON 与一键彻底清空。
- **验收**：单测覆盖跨日翻天、Top5 统计、原子写入与一键清空。

#### P6-2 次日引用、关系度语气与深夜作息弧线
- **落点**：`renderer/pet-speech.js`、`renderer/pet-motion.js`、`renderer/pet.css`
- **具体改动**：
  - **次日引用**：次日首次启动优先抽取带昨日上下文的台词（例：“昨晚快一点还在听歌，今天精神还好吗？”、“又是你最近常听的 `{topArtist}`”）；
  - **关系度驱动**：影响台词亲近档位与主动互动倾向；
  - **深夜作息弧线（23:00~05:00）**：自动切淡紫低亮色温、动作速度倍率降到 `0.8x`、默认待机更倾向 `daydream / drowsy`，降低夜间视觉刺眼度。
- **验收**：时间注入单测可稳定复现次日引用与深夜降速降亮策略。

---

### Phase 7 · 差异化与后置项（按验证结果逐项开启）

| 任务包 | 内容 | 放进后置的原因 |
|---|---|---|
| **P7-1 桌面歌词独立窗** | 复用 `renderer/app.js:728` 已有 LRC 解析，新增独立透明可穿透歌词窗 + 桌宠跟唱律动 | 需新增 Electron 窗口管理与多屏坐标持久化 |
| **P7-2 滚轮控音与胸口音量条** | 指针悬停桌宠时滚轮直接调音量，胸口弧形音量条瞬时浮现 | 依赖 P2 部位热区稳定后再加手势 |
| **P7-3 锁屏 / 全屏 / 会议抑制** | 接入 `powerMonitor`（锁屏自动深睡）+ 前台全屏游戏/投屏检测自动隐藏（对齐 DT-05） | Windows 全屏误判需要白名单与一键恢复托盘项 |
| **P7-4 轻量 LLM 与预生成短语音** | ① 先上 20~30 条预生成语音短句；② LLM 只接“用户主动点击/输入提问”单通道，本地台词继续接住 90% 日常反应 | 避免过早接大模型把本地攒起来的鲜活度冲成客服味 |

---

## 四、先定后并行的 3 个共享接口契约

为了支持 **Phase 2 / 3 / 4 多 worker 并行不撞车**，约定以下只增不破坏的接口：

### 4.1 `player:beat` 节拍负载扩展（Phase 2-2）
```js
// 现有字段完整保留，新增可选字段
{
  at: Number,        // performance.now()
  strength: Number,  // 0..1 瞬时鼓点强度
  energyAvg: Number, // 0..1 近 8 拍平滑能量均值
  tier: 'chill' | 'groove' | 'hype'
}
```

### 4.2 台词引擎调用契约 `window.lumiSpeech`（Phase 3 ↔ Phase 5/6）
```js
window.lumiSpeech = {
  trigger(scene, ctx = {}, opts = { proactive: false }), // 返回 { spoken, text, mood, reason }
  setEnabled(bool),
  setSuppressProactive(bool, reason),
  getRecentLogs(),
};
```

### 4.3 记忆快照契约 `pet-memory.json`（Phase 6 ↔ Phase 3）
```json
{
  "version": 1,
  "displayName": "Lumi",
  "firstSeenDate": "2026-12-08",
  "seenDays": 1,
  "lastOpenDate": "2026-12-08",
  "lastCloseHour": 23,
  "totalListenSec": 0,
  "topArtists": [],
  "topTracks": [],
  "focusCompletedTotal": 0,
  "affinity": 30
}
```

---

## 五、质量门禁与工程红线（写入每个 worker spec）

1. **性能红线**：动画仅允许 `transform` / `opacity`；禁止在 SVG 动画路径上新增 `feGaussianBlur`、大半径 `drop-shadow` 或常驻 `will-change`；`sleeping` / `document.hidden` / `prefers-reduced-motion` 下所有微动与定时器必须停干净。
2. **零侵入正式窗口**：所有调试面板仅在 `npm run pet:preview` 下出现，正式启动与 `--snapshot` 严格保持 `260×236` 与零调试 UI。
3. **安全与合规**：遵守 `pet.html` CSP（`script-src 'self'`，无内联脚本）；不引入不必要第三方依赖；**严禁复制 AgentPet 代码**（无 LICENSE）；记忆数据全本地可查看可清空。
4. **必须交付的验收证据**：
   - 逻辑类改动（导演器/热区/台词配额/专注计时/记忆存储）全部补 Node 单元测试并通过 `node --test tests/*.test.js`；
   - 视觉/交互类改动必须跑真实 Electron 截图验收并人工复查细节（参考 Phase 1 抓出 `.eye-core` 溢出的做法）；
   - 每个 Phase 在独立 worktree 分支完成并验证通过后再由主人拍板合入 `master`。
