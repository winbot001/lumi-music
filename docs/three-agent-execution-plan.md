# Lumi 2.0 三 Agent 协作执行方案

> 版本：v1.0
>
> 日期：2026-12-04
>
> 主文档：[Lumi 2.0 完全体桌宠企划案 v2](complete-pet-proposal-v2.md)
>
> 基线：`winbot001/lumi-music`，`master@a8260d4`
>
> 适用 Agent：Codex、Claude Code、DeepSeek Harness

---

## 一、方案结论

采用“Codex 主控与集成、Claude Code 负责表现层、DeepSeek Harness 负责 Agent Core”的三条泳道协作。

```text
                       人类产品负责人
                            │
                     产品决策 / 验收 / 发布
                            │
                  ┌─────────▼─────────┐
                  │ Codex 主控与集成   │
                  │ 架构 / 契约 / 合入  │
                  └──────┬──────┬─────┘
                         │      │
            ┌────────────▼─┐  ┌─▼────────────┐
            │ Claude Code  │  │ DeepSeek      │
            │ 桌宠与播放器  │  │ Agent Core    │
            │ UI / E2E     │  │ 工具 / 安全   │
            └──────┬───────┘  └──────┬────────┘
                   │                 │
                   └────提交与测试─────┘
                            │
                     Codex 串行集成
```

核心原则：

1. **主线程只保留一个主控。** Codex 负责任务编译、契约冻结、代码审查、合并和最终验收。
2. **两条实现泳道互不直接修改对方的文件。** Claude Code 负责 `renderer/` 和表现层测试；DeepSeek Harness 负责 `agent-core/`、`tool-broker/` 和对应测试。
3. **一个任务、一个分支、一个 worktree、一个所有者。** 任意时刻不在同一目录并行写代码。
4. **先冻结合同，再并行实现。** IPC、事件、动作、工具、记忆的 Schema 由 Codex 维护。
5. **Agent 的自述不算完成。** 必须由主控检查 diff、运行测试、复现结果后才合并。
6. **人类保留产品和安全决策权。** 名称、人格、美术、权限扩张和发布必须由人拍板。

这里的“三 Agent 协作”是**研发协作模式**，不是 Lumi 产品最终运行时。Lumi 最终用户不需要安装 Codex、Claude Code、DeepSeek Harness 或 AgentPet。

---

## 二、当前环境核对

### 2.1 Agent 入口

| Agent | 协作入口状态 | 本地命令 | 使用方式 |
| --- | --- | --- | --- |
| Codex | available | `C:\Users\hzwangxiuguo\AppData\Roaming\npm\codex.ps1` | 当前主线程，负责主控、实现、集成和验收 |
| Claude Code | available | `C:\Users\hzwangxiuguo\.local\bin\claude.exe` | 通过 Codex++ 协作入口或 Claude Code CLI 派发 |
| DeepSeek Harness | available | 非 PATH 命令 | 通过 Codex++ 协作入口派发，不使用 `dsh` 命令假设 |
| Google Antigravity | unavailable | 未配置 | 本方案不依赖，也不作为兜底自动替换 |

注意事项：

- `available` 只证明找到可执行文件，不证明登录状态、额度或协议一定正常。
- 每个外部 Agent 当前并发上限为 1，因此每个泳道一次只派一个任务。
- DeepSeek Harness 不注册为 `dsh` 或 `deepseek` 终端命令，脚本中不要写死这些命令。
- 外部 Agent 运行失败或中断时，不自动重发；先检查它是否已经改文件。

### 2.2 仓库与工程基线

| 项目 | 当前状态 | 对协作的影响 |
| --- | --- | --- |
| Git | `master@a8260d4`，W0 代码基线 `integration/lumi-2@012e7d6` | 从集成分支建立 W1 任务分支 |
| 工作区 | 文档进入 Git 后保持 clean | 实施代码仍在独立 worktree |
| 技术栈 | Electron 37 + 原生 HTML/CSS/JS | 先增量重构，不整体换框架 |
| 主进程 | `main.js` 约 1,012 行 | 窗口、IPC、音乐、托盘耦合，需要逐步拆分 |
| 桌宠 | `renderer/pet.js`、`pet-motion.js` | Claude Code 的主要工作区 |
| 测试 | `node --test`，8/8 通过 | 只能覆盖文本修复，不能证明窗口和权限安全 |
| 依赖 | integration 已锁定 Electron `37.10.3` 和公共 registry 锁文件 | 已在 W0 关闭 |
| Agent Core | 不存在 | DeepSeek Harness 的主要新增工作区 |
| Tool Broker | 不存在 | 必须先有权限模型，再接真实工具 |
| CI / 签名 / 更新 | 不存在 | Beta 前必须补齐 |

### 2.3 环境上非常重要的限制

- 本机 Node 24 与 Electron 37.10.3 已完成启动和 snapshot 验证；外部 CI 兼容性仍需在 W7/W11 验证。
- `npx electron` 曾下载 Electron 45.6.1，不代表项目锁定版本。
- 未检出 `cl` / `msbuild`，使用原生 SQLite 前可能需要 Visual Studio Build Tools。
- 当前没有正式模型、API Key、TTS/STT、机器人名称和动画资产。
- AgentPet 仓库没有 LICENSE；研发可以参考思路，代码复用必须先授权。

---

## 三、协作模型

### 3.1 三个角色

#### Codex：主控、架构和集成

负责：

- 把产品需求编译成任务包。
- 维护 `contracts/`、跨进程事件和版本兼容。
- 修改 `main.js`、`preload.js`、`electron/`、构建和发布配置。
- 审查所有 Agent 的 diff。
- 负责合并、最终测试、回滚和发布。
- 在 Agent 结果冲突时做技术裁决。
- 维护总体进度和风险台账。

不负责：

- 在同一时段包揽全部实现。
- 在未冻结契约前同时启动三个大任务。
- 代替人类决定角色正式名称和视觉风格。

#### Claude Code：桌宠体验和播放器表现层

负责：

- `renderer/pet.js`、`renderer/pet-motion.js` 的状态机重构。
- 机器人表情、动作、触摸、拖拽和气泡表现。
- 三种播放器形态、设置页、无障碍、响应式与视觉细节。
- 播放器与桌宠的 UI 动画和 E2E 回归。
- 对可见行为提供截图、录屏或自动化断言。

不负责：

- 直接执行 shell、文件写入或 MCP 工具。
- 修改权限策略和 Agent Core 底层。
- 自行决定公共事件 Schema。
- 在同一任务里同时重写播放器和 Agent Core。

#### DeepSeek Harness：Agent Core、记忆和工具安全

负责：

- `agent-core/` 的进程骨架、模型路由、会话和摘要。
- SQLite 记忆、TTL、确认、遗忘和导出。
- Tool Broker、风险分级、超时、取消和审计。
- MCP stdio / Streamable HTTP 客户端。
- Codex、Claude、DSH 的状态桥接适配器。
- 安全测试、越权测试和失败恢复。

不负责：

- 修改 `renderer/` 的视觉实现。
- 替换主进程窗口和播放器逻辑。
- 直接获得无限制文件系统或 shell。
- 未经审查把工具注册为默认可执行。

#### 人类产品负责人：边界和验收

负责：

- 正式名称、机器人外观、声音风格和人格边界。
- 功能优先级、首版生产力场景和预算。
- 审批高风险能力进入 Beta。
- 判断“像伙伴”还是“像工具”的产品体验。
- 授权 AgentPet 代码复用、素材采购和商业发布。

### 3.2 泳道和文件所有权

| 路径/模块 | 主负责人 | 指定审查者 | 禁止并行修改 |
| --- | --- | --- | --- |
| `main.js`、`preload.js`、未来 `electron/` | Codex | DeepSeek | 是 |
| `contracts/`、Schema、事件版本 | Codex | Claude + DeepSeek | 是 |
| `renderer/app.js`、`styles.css`、`index.html` | Claude Code | Codex | 是 |
| `renderer/pet.js`、`pet-motion.js`、`pet.html`、`pet.css` | Claude Code | Codex | 是 |
| `agent-core/` | DeepSeek Harness | Codex | 是 |
| `tool-broker/` | DeepSeek Harness | Codex | 是 |
| `lib/store.js`、数据迁移 | Codex | DeepSeek | 是 |
| `tests/unit/` 新增单测 | 对应实现者 | 另一实现者 | 按文件 |
| `tests/e2e/` 窗口和 UI | Claude Code | Codex | 按文件 |
| `tests/security/` | DeepSeek Harness | Codex | 按文件 |
| `package.json`、锁文件、构建配置 | Codex | 安全/平台角色 | 是 |
| `assets/robot/` 资源 | 人类/美术 + Claude 实现 | Codex | 是 |
| `docs/` 架构与验收记录 | Codex | 对应负责人 | 按文件 |

规则不是建议，而是合并门禁：任务修改了允许路径之外的文件，默认退回。

### 3.3 三种协作通道

| 通道 | 用途 | 是否作为最终证据 |
| --- | --- | --- |
| 任务包 | 携带背景、文件边界、验收标准 | 是 |
| Git 分支和提交 | 承载代码事实 | 是，最终证据 |
| `.agent-progress/` 日志 | 记录过程、报错和未完成项 | 否，只用于追踪 |
| Agent 对话摘要 | 快速沟通 | 否，必须回到 diff 和测试 |
| 截图/录屏 | UI 与窗口验收 | 是，配合自动化断言 |

---

## 四、协作纪律

1. **禁止在主工作区直接开发。** 保持 `F:\VS_t\LumiMusic` 作为控制仓库；实现放在独立 worktree。
2. **主分支不直接接实现。** 所有任务从 `integration/lumi-2` 切出，合并回该分支。
3. **契约先行。** 任何跨进程字段变动先由 Codex 修改 `contracts/`，再分发任务。
4. **一个任务只解决一个可验收目标。** 不把“聊天、记忆、语音和换模型”混为一个任务。
5. **Agent 开工前先只读。** 先读依赖文件和现有实现，再写代码。
6. **每个任务必须自测。** 输出实际运行命令、结果和未覆盖风险。
7. **不得修改 `package.json`。** 依赖变更由 Codex 单独提交，避免三路锁文件冲突。
8. **不得私自安装全局依赖。** 需要新依赖时先在报告中提出。
9. **不得把密钥写进任务包。** 使用系统安全存储或用户环境；日志中不打印 Key。
10. **不得执行高风险外部动作。** 发布、删除、发送消息、远程推送默认由人类批准。
11. **不复制 AgentPet 代码。** 当前仓库无 LICENSE，只能参考架构和交互。
12. **失败不自动重发。** 中断任务先检查 worktree、提交和文件状态。
13. **合并串行。** 同时最多一个任务进入集成分支。
14. **每次合并后重跑基线。** 不只信任务分支自己的测试。
15. **进度文件不提交。** `.agent-progress/` 只用于工作留痕。

---

## 五、Worktree 与分支方案

### 5.1 目录布局

建议使用四个 worktree：

```text
F:\VS_t\Lumi-worktrees\integration   集成分支，Codex 专用
F:\VS_t\Lumi-worktrees\codex          Codex 实现任务
F:\VS_t\Lumi-worktrees\claude         Claude Code 任务
F:\VS_t\Lumi-worktrees\deepseek       DeepSeek Harness 任务
```

当前主控制仓库：

```text
F:\VS_t\LumiMusic
```

### 5.2 初始化命令

以下命令在正式启动执行时运行；本文档只定义方案，不自动创建。

```powershell
$machineRoot = 'F:\VS_t'
$worktreeRoot = Join-Path $machineRoot 'Lumi-worktrees'
New-Item -ItemType Directory -Path $worktreeRoot -Force | Out-Null

Set-Location 'F:\VS_t\LumiMusic'
git worktree add -b integration/lumi-2 "$worktreeRoot\integration" master
git worktree add -b agent/codex/seed "$worktreeRoot\codex" integration/lumi-2
git worktree add -b agent/claude/seed "$worktreeRoot\claude" integration/lumi-2
git worktree add -b agent/deepseek/seed "$worktreeRoot\deepseek" integration/lumi-2
```

不要让多个 worktree 检出同一个分支。

### 5.3 每个任务的短分支

每次派发前，从最新集成分支切一个短分支：

| 泳道 | 分支格式 | 示例 |
| --- | --- | --- |
| Codex | `task/codex-<id>` | `task/codex-con-001` |
| Claude | `task/claude-<id>` | `task/claude-pet-002` |
| DeepSeek | `task/deepseek-<id>` | `task/deepseek-core-003` |

任务合并后，该短分支不再继续添加无关功能。下一任务从新的集成分支状态切出。

### 5.4 分支生命周期

```text
integration/lumi-2
        │
        ├─ task/...-001  → review → merge
        │
        ├─ task/...-002  → review → merge
        │
        └─ task/...-003  → review → merge
```

### 5.5 Commit 规范

```text
feat(contracts): add pet action event schema
feat(pet): extract expression state machine
feat(core): add model router adapter
fix(core): reject path traversal in file tool
test(security): cover unapproved shell execution
docs(agent): record worktree handoff rules
```

一个提交只包含一个主题。禁止 `update files`、`fix bug` 这类无法审查的提交信息。

---

## 六、任务包与交接格式

### 6.1 标准任务包

主控派发任务时使用以下结构，不把聊天上下文直接丢给执行 Agent。

```ts
type AgentTaskEnvelope = {
  taskId: string;
  title: string;
  owner: 'codex' | 'claude' | 'deepseek';
  reviewer: 'codex' | 'claude' | 'deepseek';
  baseRef: string;
  worktree: string;
  branch: string;
  objective: string;
  contextFiles: string[];
  allowedPaths: string[];
  forbiddenPaths: string[];
  requirements: string[];
  acceptanceCriteria: string[];
  testCommands: string[];
  dependencies: string[];
  deliverable: string;
  riskLevel: 'low' | 'medium' | 'high';
  stopConditions: string[];
};
```

### 6.2 必填上下文

每个任务至少提供：

1. 当前角色是机器人，不是猫，正式名称未定。
2. `Lumi` 是项目/应用代号，不是角色正式名称。
3. 当前分支和基线提交。
4. 只允许修改的路径。
5. 不允许修改的路径。
6. 公共契约文件。
7. 必须运行的测试。
8. 完成报告格式。
9. 遇到冲突时的停止条件。

### 6.3 完成报告

```text
任务编号：
结果：completed / partial / blocked
分支：
提交：
修改文件：
实现摘要：
测试命令与结果：
截图/日志：
已知风险：
未完成项：
需要主控决策：
```

`partial` 和 `blocked` 都是合法结果，不允许把未完成工作包装成 completed。

### 6.4 主控验收证据

Codex 合并前必须自行检查：

- `git status` 是否干净。
- `git diff integration/lumi-2...task-branch` 是否只触碰允许文件。
- 是否有调试代码、Key、用户路径和临时截图。
- 是否新增或修改测试。
- 测试是否在当前集成状态仍通过。
- 失败是否可见，而不是被吞掉。
- 文档和契约是否同步。

---

## 七、24 周三 Agent 执行排期

### 7.1 总览

| 波次 | 周期 | 目标 | Codex | Claude Code | DeepSeek Harness | 放行门 |
| --- | --- | --- | --- | --- | --- | --- |
| W0 | 启动前 2～3 天 | 协作与环境基线 | 建 worktree、锁版本、定义任务板 | 只读 UI 审计 | 只读 Agent Core 审计 | 三入口可派发 |
| W1 | 第 1～2 周 | 契约与技术验证 | 事件/动作/工具契约、窗口 Spike | 桌宠状态盘点、DPI/交互 Spike | utilityProcess、模型接口骨架 | 契约 v0.1 |
| W2 | 第 3～4 周 | 机器人存活层 A | 主进程拆分、设置 IPC | 表现层抽取、表情动作映射 | 会话骨架、离线台词适配 | 无 AI 可运行 |
| W3 | 第 5～6 周 | 机器人存活层 B | 数据服务、错误恢复 | 触摸、拖拽、三形态、气泡 | 模型路由、流式协议 | 3 天稳定 |
| W4 | 第 7～8 周 | 陪伴大脑 A | IPC 安全、隐私入口 | 对话 UI、错误态 | 对话、人格、取消/重试 | MVP Alpha |
| W5 | 第 9～10 周 | 记忆与主动行为 | 迁移、备份、审计接入 | 记忆中心 UI | SQLite 记忆、TTL、主动策略 | 记忆可删 |
| W6 | 第 11～12 周 | 语音与多模态 | 权限和密钥边界 | 听/说/打断动作 | TTS/STT 抽象、多模态编排 | 默认关闭麦克风 |
| W7 | 第 13～14 周 | 无障碍与性能 | 进程级性能门 | 设置、键盘、低动效、回归 | 成本、延迟、离线降级 | 性能门通过 |
| W8 | 第 15～16 周 | Tool Broker | 主进程受限 API | 审批和任务卡 | 注册、策略、超时、审计 | 未授权工具不可执行 |
| W9 | 第 17～18 周 | MCP 与 Agent 桥 | Codex 状态适配 | Agent 状态动作和摘要 | MCP 两种传输、Claude/DSH 适配 | 30 条安全用例 |
| W10 | 第 19～20 周 | 音乐与动画完整体 | 窗口和资源加载 | 2.5D、歌词、专注模式 | 音乐上下文接口 | 性能与美术门 |
| W11 | 第 21～22 周 | 发布工程 | 打包、签名、更新、迁移 | 开箱体验和设置收口 | 崩溃隔离、脱敏监控 | 安装升级回滚 |
| W12 | 第 23～24 周 | Beta 硬化 | 集成、发布、验收 | E2E 与体验回归 | 安全、隐私、压测 | 20 人 7 天 Beta |

### 7.2 W0：协作与本机基线

> 2026-12-04 状态：**已关闭**。三路只读审计齐备，DeepSeek 64K 上限和最终审计成功，Claude `Write`/`Bash`/`PowerShell` 探针通过；4 个 P0 保留为 W1 工具能力门禁。详见 [W0 环境与审计闭环报告](w0-environment-report.md)。

目标：在写产品代码前，证明三个 Agent 都能按同一规则工作。

Codex：

- 创建集成分支和 worktree。
- 记录 Node、Electron、npm、Git 和 CLI 实际状态。
- 安装依赖并生成锁文件；如果没有网络或权限，记录为阻塞。
- 建立任务板和 `.agent-progress` 规范。
- 运行 `node --test` 和启动验证。

Claude Code：

- 只读审计 `renderer/pet.js`、`pet-motion.js`、`pet.html`、`pet.css`。
- 输出状态机、动作、触摸热区、窗口通信和测试缺口。
- 不修改文件。

DeepSeek Harness：

- 只读审计 `main.js`、`preload.js`、`lib/store.js`。
- 输出 Agent Core 边界、IPC 风险、SQLite 迁移点和工具权限缺口。
- 不修改文件。

主控交付：

- 一页“环境可复现报告”。
- 三个 Agent 的只读审计摘要。
- 任务包模板和文件所有权冻结。

放行条件：

- 三个 Agent 至少各成功完成一个只读任务。
- 基线测试仍为 8/8。
- 主工作区没有被并行 Agent 修改。

### 7.3 W1：契约与三个 Spike

目标：把“可能会做”变成可演示、可测试的技术事实。

Codex：

- 新建 `contracts/`，先以 TypeScript + Zod 定义：
  - `music.state`
  - `music.beat`
  - `chat.delta`
  - `pet.expression`
  - `pet.action`
  - `tool.pending`
  - `agent.state`
  - `memory.notice`
- 完成透明置顶、局部可点和点击穿透 Spike。
- 定义 IPC 版本策略：主版本不兼容，次版本可加字段。

Claude Code：

- 把现有机器人表情和动作按语义分类，不直接绑定 HTML 元素。
- 做 100%/125%/150%/200% DPI 和双屏布局 Spike。
- 输出动作状态切换图和 UI 事件需求。

DeepSeek Harness：

- 建立 `agent-core` utilityProcess 最小骨架。
- 证明 Agent Core 崩溃后主窗口和播放器仍存活。
- 只定义模型适配器接口，不接正式 Key。

合并顺序：

1. Codex 的 `contracts/`。
2. DeepSeek 的进程骨架，使用契约占位。
3. Claude 的 DPI/状态 Spike，使用冻结事件。

放行条件：

- 三个 Spike 都能在真实 Windows 桌面演示。
- 机器人空闲 10 分钟平均单核 CPU 目标 ≤ 2%。
- 任何事件缺字段时，接收端能拒绝并报告，而不是崩溃。

### 7.4 W2：机器人存活层 A

目标：即使没有任何 AI，也必须是可长期运行的机器人音乐桌宠。

Codex：

- 将 `main.js` 的窗口、托盘、IPC 和状态存储按边界逐步拆分。
- 新增 `electron/` 目录，但保留现有启动入口兼容。
- 实现名称配置、设置读取、错误恢复和主进程日志分域。
- 只由 Codex 修改 `package.json` 和依赖。

Claude Code：

- 从 `pet-motion.js` 抽离机器人状态机。
- 用 `RobotMood` 和 `RobotAction` 取代分散字符串。
- 实现 12 类基础表情的占位资源映射。
- 保持现有 SVG 作为回退，不在本阶段重画正式资产。

DeepSeek Harness：

- 完成流式消息事件和取消协议。
- 新增本地台词适配器，模型不可用时返回离线台词。
- 设计会话存储接口，但本阶段可使用 JSON 测试替身。

放行条件：

- 机器人可在 `idle / curious / happy / thinking / listen / speaking / sleep` 间切换。
- 关掉 AI 后仍能播放、互动和睡眠。
- 现有 IPC 没有无声破坏。

### 7.5 W3：机器人存活层 B 与 MVP 雏形

目标：完成可日常使用的桌宠外壳。

Codex：

- 完成设置中心和本地状态 Schema。
- 处理开机启动、托盘、全屏/会议抑制和错误恢复。
- 为 Agent Core 预留受限 RPC，不开放任意文件路径。

Claude Code：

- 实现头部、脸部、核心、手臂和天线的部位热区。
- 完成拖拽物理、边缘吸附、三形态和气泡卡。
- 做 Win32 窗口拖拽回归截图。
- 为发言、倾听、工作和等待审批增加可见状态。

DeepSeek Harness：

- 接入一个 OpenAI 兼容模型适配器。
- 实现流式、取消、重试、超时和错误分类。
- 人格 Prompt 只包含角色规则，不直接拼文件系统内容。

放行条件：

- 连续运行 3 天不需要重启。
- 无 Key 时有明确“未配置”，不冒充模型回答。
- 对话取消后 300ms 内停止输出。

### 7.6 W4：陪伴大脑与 MVP Alpha

目标：形成一个闭环：用户说话、机器人回应、行为可见、错误可恢复。

Codex：

- 收紧 IPC：参数校验、来源校验、超时、大小限制。
- 读写分离：渲染层不接触 Node 和文件系统。
- 定义模型调用费用和错误信息的最小遥测字段，默认脱敏。

Claude Code：

- 完成聊天面板、流式气泡、取消、重试、错误态。
- 为模型延迟和失败提供机器人状态，而不是永久转圈。
- 完成基础设置页和首次启动引导。

DeepSeek Harness：

- 实现人格契约 v1 和结构化动作输出。
- 实现会话历史、上下文压缩和模型切换。
- 增加离线台词、网络失败、限流和超时的降级测试。

放行条件：

- 换模型后人格边界仍然生效。
- 模型错误、断网、无 Key 都有可恢复路径。
- 所有新 IPC 都有契约测试。

### 7.7 W5：长期记忆、隐私与主动行为

目标：让机器人“记得”，且用户能控制它忘记。

Codex：

- 引入 SQLite ABI 方案和数据迁移框架。
- 完成备份、导出、恢复和删除入口。
- 将记忆操作接入审计，但不记录完整敏感原文。

Claude Code：

- 实现记忆中心：列表、来源、确认、编辑、删除。
- 实现主动行为设置：频率、勿扰、关闭入口。
- 为“为什么提醒我”提供可展开说明。

DeepSeek Harness：

- 实现会话摘要、长期事实、TTL、确认状态。
- 实现主动行为策略引擎：触发、相关性、频控、冷却。
- 编写删除、过期、迁移和错误恢复测试。

放行条件：

- 用户能查看到底记住了什么。
- 删除后主库、摘要和缓存均不再召回。
- 勿扰模式下不弹主动气泡。

### 7.8 W6：语音与多模态

目标：从“能打字”升级为“能听、能说、能被打断”。

Codex：

- 定义麦克风、截图、文件选择的权限状态。
- 为 TTS/STT 密钥和临时音频提供隔离存储。
- 增加进程崩溃和录音异常恢复。

Claude Code：

- 完成听、思考、说话、打断和错误状态。
- 做口型或灯光替代反馈，不把嘴型当唯一进度信号。
- 增加键盘替代操作和无障碍标签。

DeepSeek Harness：

- 建立 TTS/STT 供应商接口。
- 实现录音停止、语音打断、文本回退和音频清理。
- 增加多模态大小、时长、格式和敏感数据处理。

放行条件：

- 麦克风默认关闭，开启时有持续可见状态。
- 语音打断停止 ≤ 300ms。
- 无 TTS 授权时自动回退字幕和动作。

### 7.9 W7：性能、成本与可用性

目标：为长期常驻和模型成本建立真实预算。

Codex：

- 分进程记录主进程、渲染层、Agent Core 的 CPU/内存。
- 做 8 小时泄漏测试和冷启动测量。
- 评估低配机、双屏和混合 DPI 基线。

Claude Code：

- 实现减少动效、低帧率、透明度和字号设置。
- 优化桌宠渲染树，避免空闲动画持续强制重排。
- 完成键盘导航和焦点回归。

DeepSeek Harness：

- 增加 Token/费用估算、模型优先级、缓存和超时策略。
- 对长上下文、失败重试和预算耗尽做测试。
- 输出本地模型与云模型的降级矩阵。

放行条件：

- 空闲单核 CPU ≤ 2%，播放 + 动画 ≤ 8%。
- 常驻内存目标 ≤ 300MB，分项可解释。
- 达到预算上限时停止调用并提示用户。

### 7.10 W8：Tool Broker

目标：让 Agent 能做事，但不能直接拿到整台电脑。

Codex：

- 定义主进程向 Tool Broker 暴露的最小能力 API。
- 文件路径在进入工具前做规范化、工作区校验和链接逃逸检查。
- 所有工具调用具备取消、超时和审计 ID。

Claude Code：

- 实现审批卡、风险等级、影响范围和“拒绝/允许一次/本会话允许”。
- 为执行中、完成、失败、取消提供机器人动作。
- 设计不遮挡桌面的长任务摘要。

DeepSeek Harness：

- 实现工具注册、Schema 校验、风险分级和策略判断。
- 默认只读；写入、shell、发送、发布默认 `ask` 或 `deny`。
- 实现审计日志和错误恢复。

放行条件：

- 未注册工具不能执行。
- 路径逃逸、命令注入、超时和取消测试通过。
- UI 显示“允许”不代表永久允许，作用域必须清楚。

### 7.11 W9：MCP 与 Agent 状态桥

目标：让桌宠看见外部 Agent，而不是把 IDE 塞进桌宠。

Codex：

- 实现 Codex 事件适配器。
- 定义 Agent 任务、状态、审批、摘要的安全边界。
- 校验外部事件不能伪造“已批准”。

Claude Code：

- 实现规划、执行、等待审批、完成、失败和中断动作。
- 增加任务摘要卡，可打开详细日志。
- 避免频繁气泡造成打扰。

DeepSeek Harness：

- 实现 MCP stdio 和 Streamable HTTP。
- 统一两种传输的风险策略和审计。
- 扩展 Claude、DSH 适配器；外部 CLI 不在时不阻塞主路径。

放行条件：

- 至少 30 条安全用例通过。
- MCP 两种传输都在同一权限层。
- Agent 崩溃不影响播放器和机器人。

### 7.12 W10：动画、音乐与“完全体”体验

目标：补齐角色表现和 Lumi 的音乐差异化。

Codex：

- 接入动画资源加载、版本和回退策略。
- 估算 2.5D 方案对启动、内存和包体影响。
- 保证资源加载失败时回退 SVG。

Claude Code：

- 实现 2.5D/骨骼版本或经性能验证的 Live2D 替代。
- 完成音乐节拍、歌词高亮、专注和睡眠模式。
- 做 20 个高价值交互的视觉回归。

DeepSeek Harness：

- 把音乐上下文作为只读上下文注入对话。
- 不把歌词或音频上传作为默认行为。
- 增加音乐信息错误和版权来源降级。

放行条件：

- 动画升级不破坏 8 小时稳定性。
- 音频/节拍不可用时仍能自然轻摆。
- 角色动作不会在低帧率机器上抖动或穿模。

### 7.13 W11：安装、签名、更新与迁移

目标：从“源码能跑”变成“用户能安装”。

Codex：

- 引入标准打包、签名、增量更新和失败回滚。
- 增加 SQLite 迁移、备份和数据兼容测试。
- 产出干净 Windows 环境安装验证记录。

Claude Code：

- 完成首次开箱体验、命名占位、隐私选项和基础设置。
- 检查安装后窗口位置、DPI 和托盘恢复。
- 提交安装后 E2E 清单。

DeepSeek Harness：

- 实现脱敏崩溃观测和 Agent Core 独立重启。
- 检查崩溃包不含 API Key、完整对话和用户路径。
- 增加更新后模型配置迁移测试。

放行条件：

- 安装、启动、升级、回滚和卸载均可复现。
- 升级不丢播放列表、记忆和权限设置。
- 失败版本能够回到上一个可用版本。

### 7.14 W12：Beta 硬化

目标：连续 7 天真实使用，不以 Demo 代替产品。

Codex：

- 串行合并所有待验收分支。
- 跑完整回归、性能、安全和迁移矩阵。
- 冻结 Beta 范围，只修复阻塞问题。

Claude Code：

- 执行 20 人内测的界面、动作、语音和桌面回归。
- 整理可复现 bug、截图、窗口环境和修复优先级。

DeepSeek Harness：

- 执行安全红队、隐私删除、模型故障和工具失败测试。
- 检查日志、审计和成本异常。

放行条件：

- 20 名内测用户连续使用 7 天。
- 8 小时内存增长 ≤ 15%。
- 阻断级安全、隐私和数据丢失问题为 0。
- 所有已发布 P0 有正常、失败和权限路径证据。

---

## 八、首轮任务板

### 8.1 第一批只读任务

| 任务 ID | 负责人 | 目标 | 允许修改 | 交付 |
| --- | --- | --- | --- | --- |
| AUD-CLAUDE-001 | Claude Code | 桌宠表现层审计 | 无 | 状态机、交互、性能、测试缺口 |
| AUD-DSH-001 | DeepSeek Harness | 主进程与 Agent 边界审计 | 无 | IPC、权限、SQLite、崩溃风险 |
| AUD-CODEX-001 | Codex | 环境与测试基线 | 无 | 版本、安装、测试和启动结果 |

### 8.2 第二批冻结任务

| 任务 ID | 负责人 | 依赖 | 允许路径 | 验收 |
| --- | --- | --- | --- | --- |
| CON-001 | Codex | 三份审计 | `contracts/`、对应测试 | Schema 可解析，错误输入被拒绝 |
| WIN-001 | Codex | 契约 v0.1 | `electron/`、`main.js`、`preload.js` | 穿透、局部可点、多屏可演示 |
| PET-001 | Claude Code | 契约 v0.1 | `renderer/pet*`、`tests/e2e/` | 状态机可切换，截图回归通过 |
| CORE-001 | DeepSeek Harness | 契约 v0.1 | `agent-core/`、`tests/security/` | utilityProcess 崩溃可恢复 |

### 8.3 第三批并行任务

| 任务 ID | 负责人 | 允许路径 | 验收 |
| --- | --- | --- | --- |
| PET-002 | Claude Code | `renderer/pet*` | 12 类表情、触摸、拖拽、三形态 |
| CHAT-001 | DeepSeek Harness | `agent-core/` | 流式、取消、超时、离线台词 |
| DATA-001 | Codex | `electron/`、`contracts/`、`lib/store.js` | 设置、迁移、错误恢复 |

---

## 九、Agent 派发模板

### 9.1 通用模板

```text
你是 Lumi 2.0 的 <agent role>，只负责本任务。

工作区：<absolute worktree>
分支：<branch>
基线：<commit>
任务编号：<taskId>

产品背景：
- 角色是机器人，不是猫。
- Lumi 是项目/应用代号，机器人正式名称未定。
- 音乐是差异化核心，AI 是陪伴层。

目标：
<single objective>

必须先读：
- F:\VS_t\LumiMusic\docs\complete-pet-proposal-v2.md
- F:\VS_t\LumiMusic\docs\three-agent-execution-plan.md
- <relevant source files>

允许修改：
- <allowedPaths>

禁止修改：
- package.json / package-lock.json
- 不属于本任务的模块
- 用户数据、密钥和系统配置

要求：
- 先只读分析，再实施。
- 保持现有 MIT 边界，不复制 AgentPet 代码。
- 不安装全局依赖，不运行管理员操作。
- 不执行发布、删除、发送消息和外部副作用。
- 遇到契约冲突、文件重叠或未知状态时停止并报告。

测试：
- <testCommands>

交付：
1. 实现或调查结论。
2. 修改文件列表。
3. 实际测试命令和输出。
4. 截图/日志路径（适用时）。
5. 风险、未完成项和需要主控决策的事项。

完成不等于提交成功。不要声称完成，除非验收条件全部满足。
```

### 9.2 Claude Code 专用补充

```text
重点是机器人在桌面上的可见行为：
- 机械而非猫科。
- 动作状态必须可中断、可回退。
- 低帧率模式下仍可辨识。
- 任何视觉升级必须保留 SVG 回退。
- 提交 UI 截图和自动化断言，不只描述“看起来正常”。
```

### 9.3 DeepSeek Harness 专用补充

```text
重点是隔离和可控：
- Agent Core 不直接获得渲染层或任意文件权限。
- 工具调用必须经过 Schema、Policy、Audit。
- 写操作和外部副作用默认 ask/deny。
- 所有外部进程和 MCP 必须支持超时、取消和错误恢复。
- 不打印 API Key、完整敏感对话和非必要用户路径。
```

### 9.4 审查模板

```text
你是独立审查者，不修改代码。

审查对象：<branch/commit>
需求来源：<taskId>

检查：
- 是否超出允许路径
- 是否破坏公共契约
- 是否存在权限绕过、路径逃逸、命令注入
- 是否吞错误、留死循环、无清理资源
- 是否缺少失败路径测试
- 是否引入未授权素材、密钥或 AgentPet 代码
- 是否符合机器人设定和命名门

输出：
- Blocking
- Important
- Nice-to-have
- 可直接复现的问题
- 建议的测试命令

没有发现问题也要说明未覆盖的风险。
```

---

## 十、合并与验收协议

### 10.1 合并顺序

1. 契约和共享类型。
2. 主进程/受限 API。
3. Agent Core 或 Pet Runtime 实现。
4. UI 集成。
5. 测试、文档和发布配置。

顺序不是按 Agent 身份，而是按依赖方向。永远先合入别人依赖的底层合同。

### 10.2 合并前检查

| 检查项 | 必须结果 |
| --- | --- |
| 工作区 | 目标分支无未提交修改 |
| 路径 | 只修改任务允许范围 |
| 公共契约 | 版本和兼容策略更新 |
| 测试 | 新测试 + 基线测试通过 |
| 安全 | 无任意 shell、无明文 Key、无路径逃逸 |
| 数据 | 有迁移和回滚方案 |
| 性能 | 没有突破当前门限 |
| 资源 | 有来源和许可证 |
| 文档 | 行为、配置和失败方式可查 |

### 10.3 合并后回归

```powershell
Set-Location 'F:\VS_t\Lumi-worktrees\integration'
node --test
npm run pet:preview
npm start
```

依赖安装完成后，再增加：

```text
npm run test:unit
npm run test:e2e
npm run test:security
npm run benchmark
```

### 10.4 冲突处理

- 两个 Agent 改同一文件：停止合并，由 Codex 决定拆分或重排。
- 公共契约变化：冻结两条实现泳道，Codex 先更新契约和测试。
- Agent 分支落后：让原负责人 rebase 或重新实现；不把冲突丢给下一个 Agent。
- 结果不确定：保留 worktree 供审计，不自动重发。
- 发现未授权代码：立即阻断合并，清理分支并重新实现。

---

## 十一、质量闸门

### Gate 0：协作与环境

- 三 Agent 各完成一次只读任务。
- 依赖、锁文件、Electron 版本可复现。
- 主工作区没有并发写入。

### Gate 1：契约与窗口

- 事件 Schema 有版本和拒绝策略。
- 点击穿透、局部可点、多屏 DPI 可演示。
- Agent Core 崩溃不影响播放器。

### Gate 2：机器人存活

- 无 AI 时仍能控音乐、互动、睡眠和恢复。
- 连续运行 3 天不需要重启。
- 空闲 CPU 达标。

### Gate 3：陪伴闭环

- 对话、取消、重试、离线降级完整。
- 人格换模型仍稳定。
- 记忆可查看、修改、删除。

### Gate 4：安全工具

- 未授权工具不能执行。
- 写操作和外部副作用默认审批。
- 30 条安全用例通过。

### Gate 5：发布

- 安装、升级、回滚、卸载可复现。
- 隐私、许可、签名和素材台账齐全。
- 20 人连续使用 7 天。

---

## 十二、失败与降级策略

| 情况 | 处理 |
| --- | --- |
| Claude Code 不可用 | 保留 Pet 分支，等待恢复；不把源码实现偷偷改派给 DSH |
| DeepSeek Harness 不可用 | 暂停 Agent Core 写任务，Codex 可先做契约和测试 |
| Agent 超时 | 先检查 worktree、进程和未提交改动，再决定续跑或取消 |
| Agent 结果只完成一半 | 标记 partial，不让下一 Agent 在未知状态上继续 |
| 代码能跑但测试失败 | 视为未完成，不进入集成分支 |
| UI 截图正常但交互异常 | 以真实窗口和 E2E 为准 |
| 模型答案看起来正确 | 需要工具结果和 Schema 验证，不把自然语言当事实 |
| 依赖冲突 | Codex 单独处理 `package.json` 和锁文件 |
| 密钥泄露 | 立即停止、撤销 Key、清理日志和分支，不继续合并 |
| 许可不清 | 阻断发布，不把“公开仓库”当作授权 |

---

## 十三、Agent 协作指标

### 13.1 过程指标

- 每 Agent 同时进行任务数：1。
- 每个任务最大跨模块数：2。
- 任务首次验收通过率：目标 ≥ 80%。
- 因越权路径退回的任务：目标 0。
- 契约变更导致返工的任务：每周统计。
- 合并后 24 小时内回归失败率：目标 ≤ 5%。
- 未记录测试结果的任务：不允许合并。

### 13.2 产品质量指标

- 空闲 10 分钟平均单核 CPU ≤ 2%。
- 播放 + 动画 ≤ 8%。
- 常驻内存 ≤ 300MB。
- 8 小时内存增长 ≤ 15%。
- 点击/拖动反馈 ≤ 100ms。
- 启动到可交互 ≤ 3s。
- 语音打断停止 ≤ 300ms。
- 未授权工具执行次数 = 0。
- 记忆删除后再次召回次数 = 0。

### 13.3 每周主控看板

| 字段 | 说明 |
| --- | --- |
| 当前波次 | W0～W12 |
| 进行中任务 | 每个 Agent 最多一个 |
| 等待审查 | 已完成但未验证的任务 |
| 阻塞项 | 环境、登录、许可、依赖、契约 |
| 本周合入 | 分支、提交、测试结果 |
| 下周门禁 | 必须关闭的 Gate |
| 风险变化 | 新增、升级、关闭 |

---

## 十四、推荐的首次启动顺序

### 第 1 步：Codex

- 创建集成分支和三个 Agent worktree。
- 完成环境基线。
- 不安装三个 Agent 都不需要的新框架。

### 第 2 步：并行只读

- Claude Code 审计桌宠表现层。
- DeepSeek Harness 审计主进程、存储和工具边界。
- 两者都不得改代码。

### 第 3 步：Codex 合并审计

- 把两份审计转成契约和任务板。
- 招标式拆分 W1，避免每个 Agent 重读全部项目。

### 第 4 步：冻结契约

- 先合入 `contracts/`。
- 再允许 Claude 和 DeepSeek 从最新集成分支开工。

### 第 5 步：三个 Spike

- Codex：窗口和 DPI。
- Claude：机器人状态机。
- DeepSeek：Agent Core 隔离。

### 第 6 步：Gate 0/1 评审

- 通过才进入 8 周 MVP。
- 不通过只修阻塞项，不继续堆功能。

---

## 十五、最终建议

1. **Codex 不只是一个执行者，而是任务编译器、契约所有者和集成门禁。**
2. **Claude Code 专注用户能看到的机器人、播放器和交互。**
3. **DeepSeek Harness 专注模型、记忆、工具和权限。**
4. **三者不共享工作目录，不共享同一分支，不同时改一个文件。**
5. **Agent 产出必须回到 Git commit、测试日志和可复现证据。**
6. **首周先做三个只读审计，再冻结契约，最后并行写代码。**
7. **MVP 前禁止同时开 2.5D、MCP、Office、语音大制作和插件市场。**
8. **AgentPet 只作为研发参考和编排思路，不能成为未经授权的产品底座。**

这套协作模式的价值不是“同时开三个窗口”，而是让三个 Agent 在明确边界下并行，最终由 Codex 串行集成，确保每个阶段都能运行、能回滚、能验收。
