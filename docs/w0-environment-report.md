# Lumi 2.0 W0 环境与审计闭环报告

> 版本：v1.1  
> 日期：2026-12-04  
> 代码基线：`integration/lumi-2@012e7d6`  
> 文档状态：本报告及证据清单进入 Git；原始运行日志仍只作为过程留痕  
> 结论：**W0 环境与三路只读审计通过；W0 协作通道通过；产品工具安全门未通过，保留到 W1**

## 一、最终结论

W0 已完成闭环，但必须按两个门分别理解：

| 门 | 结论 | 含义 |
| --- | --- | --- |
| W0 环境门 | 通过 | 精确 Electron、公共依赖锁、离线 dry-run、8/8 测试、隔离 snapshot 7/7 均可复核 |
| W0 三路只读审计门 | 通过 | Codex、Claude Code、DeepSeek Harness 均已交付最终只读审计 |
| W0 协作通道门 | 通过 | DeepSeek 64K 输出上限已修复并完成最终审计；Claude Code 的 `Write`、`Bash`、`PowerShell` 已由用户级 allow 放行并通过最小探针 |
| W0 产品工具安全门 | 不通过，按设计保留到 W1 | 当前仍有 4 个 P0；在关闭前不得向 Agent 开放真实文件、命令、网络、MCP 或模型密钥 |

因此：

- **W0 可以正式关闭。**
- **W1 可以开始，但不能把“W0 关闭”误读为“产品已获得 Agent 工具能力”。**
- W1 首先处理 P0、契约和窗口/进程边界；真实工具能力、真实模型 Key、真实 MCP、shell 和文件系统工具继续禁止。

## 二、基线与 worktree

W0 代码基线固定为 `integration/lumi-2@012e7d6`。`master@a8260d4` 是集成分支的父提交，不承担 Electron 精确锁定和公共锁文件。

| 目录 | 分支 / HEAD | 状态 | 用途 |
| --- | --- | --- | --- |
| `F:\VS_t\LumiMusic` | `master@a8260d4` + 文档提交 | 文档提交后保持 clean | 控制仓库、正式文档 |
| `F:\VS_t\Lumi-worktrees\integration` | `integration/lumi-2@012e7d6` + 文档合并提交 | clean | W0 可复现基线与后续集成分支 |
| `F:\VS_t\Lumi-worktrees\codex` | `task/codex-con-001@026382b` | clean | Codex 契约 Spike，尚未合入 integration |
| `F:\VS_t\Lumi-worktrees\claude` | `task/claude-aud-001@a8260d4` | clean | Claude 只读审计与复核 |
| `F:\VS_t\Lumi-worktrees\deepseek` | `task/deepseek-aud-001@a8260d4` | clean | DeepSeek 最终只读审计 |

`task/codex-con-001@026382b` 已通过 15/15 契约测试，但属于 W1 产出。它不得被当作 W0 安全门通过的证据，也不自动合入 `master`。

## 三、环境复验

本机复验结果：

| 项 | 结果 |
| --- | --- |
| Node | `v24.22.3` |
| npm | `11.19.1` |
| Electron | `37.10.3`，`package.json` 精确版本 |
| 依赖锁 | `package-lock.json` 使用公共 `registry.npmjs.org`，未保留企业内部 registry |
| `node --test` | 8/8 通过 |
| `npm ci --ignore-scripts --dry-run --offline` | 通过，`up to date in 489ms` |
| Electron snapshot | 退出码 0；7/7 截图生成；stderr 为空 |

复验命令：

```powershell
Set-Location 'F:\VS_t\Lumi-worktrees\integration'
node --version
npm --version
node --test
npm ci --ignore-scripts --dry-run --offline
```

snapshot 使用隔离用户目录，避免与正在运行的 Lumi 实例竞争单实例锁：

```powershell
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$profile = "F:\VS_t\.agent-progress\w0-snapshot-$stamp"
$stdout = "$profile.out.log"
$stderr = "$profile.err.log"
$electron = 'F:\VS_t\Lumi-worktrees\integration\node_modules\electron\dist\electron.exe'
& $electron . --snapshot --no-sandbox --user-data-dir="$profile" 1> $stdout 2> $stderr
"EXIT=$LASTEXITCODE"
```

本次证据运行生成了：

```text
[snapshot] player-home
[snapshot] player-nowplaying
[snapshot] player-search
[snapshot] player-library
[snapshot] pet-sleep
[snapshot] pet-wake
[snapshot] pet-dance
```

`--no-sandbox` 仅用于管理员高完整性终端下的本地快照诊断，不得进入产品启动脚本、CI 或安全验收。

截图、尺寸和哈希见：[W0 证据清单](evidence/w0/evidence-manifest.md)。

## 四、三路只读审计

### Codex

- 覆盖：主进程、窗口、preload、协议、音乐库、Store、托盘、快捷键和 snapshot。
- 结论：现有窗口具备 `contextIsolation:true`、`nodeIntegration:false`，但 `sandbox:false`；preload 暴露范围过大；主进程高度耦合；没有 Agent Core、Tool Broker、SQLite、MCP 或崩溃恢复。
- 证据：`codex-aud-001.md`，SHA256 `9b456486ea1f55919a506e09b9900aae5fc42c122f026767be104f7a21e516ab`。

### Claude Code

- 覆盖：播放器、桌宠状态源、表情、动作、点击穿透、节拍和视觉回归。
- 结论：宠物模式会隐藏播放器，而节拍循环在 `document.hidden` 时提前返回；两套状态源直接写 DOM；手臂动画被全局短路。当前是“表现层可用、契约层未建立”。
- 证据：`claude-aud-001.md`。
- 独立 W0 复核任务 `02a83c07-37f7-4446-91a4-a1b89632f14b` 已完成，复核报告为 `claude-w0-closure-review.md`，SHA256 `28270d8a46501169c24a33489a318cf22d1ec01aef10201d86a67365288697b7`。
- 该复核在 DeepSeek 最终报告落盘前执行，其中 D1“DeepSeek 审计未完成”已被后续 `deepseek-aud-002-final.md` 解决；其余文档、证据和基线问题由本报告 v1.1 及 Git 提交处理。

### DeepSeek Harness

- 最终任务：`1f35f42a-b149-4630-ba8d-64f33364fcf4`，状态 `completed`。
- 覆盖：主进程、preload、协议、Store、IPC、utilityProcess、Tool Broker、SQLite、MCP、安全、任务包和测试缺口。
- 结论：W0 只读审计门通过；产品工具能力门不通过。
- 风险计数：**P0 4、P1 7、P2 3**。
- 测试缺口：**10 类**。
- 证据：`deepseek-aud-002-final.md`，SHA256 `41c8315076880833d0cef77dca1c260cef9e8b98b5dd9411c1bace3f63ccd712`。
- 该 worktree 未修改受跟踪产品文件、未安装依赖、未联网、未发起模型请求。

## 五、P0：W1 的硬性禁止放行条件

以下 4 项是审计产出，不是 W0 环境失败；但在关闭前，Agent Core 不得获得真实工具能力。

1. **任意本地文件读取原语。** `lumi://file/` 只校验绝对路径和媒体/图片扩展名，未校验工作区、未 `realpath`、未拒绝 UNC；同时存在 `bypassCSP` 和通配 CORS。
2. **IPC 没有能力边界。** 播放器和宠物窗口共享 preload 与 channel；handler 未校验 sender/webContents、无 Schema 和大小限制；状态、扫描、元数据、窗口和退出能力对两个窗口都可能可达。
3. **渲染层未被当作不可信。** 两个窗口均为 `sandbox:false`，没有导航、新窗口和权限请求封锁；未来接收 MCP 或远程内容前必须先完成最小权限和导航封锁。
4. **Agent Core / Tool Broker 缺失。** 没有 utilityProcess、工具注册、策略、审批和审计层，任何“先接一个工具试试”都会把文件、网络和命令能力放进主进程。

W1 处理 P0 的最低验收：

- `lumi://` 文件根目录 allowlist、`realpath`、UNC/链接/设备名拒绝，移除 `bypassCSP` 和通配 CORS。
- 每个窗口独立能力矩阵、sender 校验、Schema、大小/超时限制；宠物窗口不能伪造批准或在退出应用时获得越权。
- `sandbox:true`、导航与 `window.open` 默认拒绝、权限请求默认拒绝，外链只走主进程 allowlist。
- Agent Core 使用 `utilityProcess.fork()`，不继承产品敏感环境；Core 默认不 import `fs`、`child_process`、`net`。
- Tool Broker 默认只读；写、命令、网络和外部副作用默认 `ask` 或 `deny`；审批绑定请求 ID、参数哈希、作用域和过期时间。

## 六、协作通道复验

| Agent | 复验 | 结果 |
| --- | --- | --- |
| DeepSeek Harness | 64K 输出上限修复、最小 smoke、最小写探针、完整最终审计 | 通过 |
| Claude Code | 用户级设置允许 `Write`、`Bash`、`PowerShell`，保留 `dontAsk`，未启用 bypass | 通过 |
| Codex | 契约分支写入与 15/15 测试 | 通过 |

探针只证明“可在指定 worktree 的 `.agent-progress/` 写入”，不证明生产路径写入安全。W1 派发 PET-001/CORE-001 时仍须在任务包中限定允许路径，由主控检查 diff 和测试。

DeepSeek 原审计的两次 `failed` 不应被继续描述为“当前协作通道不可用”；其根因是单次 32K 输出上限，修复到 64K 后最终审计已完成。失败任务不自动重发、先检查 worktree 的纪律继续保留。

## 七、测试缺口

当前自动化测试只有 8 条 `text-repair`，不能证明窗口、IPC、协议、Agent Core 或工具安全。以下 10 类进入 W1/W2 测试计划：

1. Store：损坏、备份过期、双损坏、并发写、超大 state、迁移。
2. IPC/协议/CSP：sender、Schema、大小上限、`lumi://` 路径/UNC、CORS、`bypassCSP`、导航封锁。
3. 渲染层：在线元数据、文件名、封面 URL、`file:`/`https:` 注入和 `openExternal` 白名单。
4. Core：启动、退出、崩溃、重启退避、僵尸进程、MessagePort 断连。
5. CHAT：流式顺序、取消、超时、重试、离线降级、重复请求。
6. Broker：allow/ask/deny、scope/expiry、审批重放、审计失败 fail-closed。
7. 红队：路径穿越、链接、ADS、8.3、命令注入、SSRF、私网、重定向、输出炸弹。
8. SQLite：迁移、备份恢复、完整性检查、删除级联、导出、ABI。
9. MCP/Bridge：恶意 server、工具撞名、注解伪造、Bridge 伪造审批、重放。
10. 窗口/E2E/性能：多屏/DPI、点击穿透、3 天稳定、8 小时内存、Key/日志脱敏。

## 八、W1 放行边界

### 可以开始

- 契约评审与合并准备。
- 窗口与 IPC 边界 Spike。
- 机器人状态机 Spike。
- Agent Core utilityProcess 骨架，但只能使用 mock provider 和测试替身。
- 文档、证据清单和测试框架补齐。

### 继续禁止

- 任意路径文件读取/写入工具。
- shell / PowerShell / 命令执行能力。
- 真实 MCP server 和插件。
- 真实模型 Key、TTS/STT Key、上传音频或截图。
- 在 P0 未关闭时把审批卡接到可执行工具上。
- 把 Codex 契约分支自动合入 `master`。

## 九、剩余环境依赖与风险

1. 尚无干净 CI 和 Windows 安装包构建链；当前“可复现”主要证明本机 integration worktree。
2. 尚未验证透明置顶、多显示器、混合 DPI、真实触摸命中与隐藏播放器节拍保活。
3. 机器人正式名称、人格边界、美术资产、声音风格仍待人类决定。
4. 尚无模型、TTS/STT、MCP 的正式账号、额度和密钥管理方案；W1 不得用真实 Key 代替 mock。
5. AgentPet 仓库没有明确 LICENSE；只能参考架构和交互，不能未经授权复制代码。
6. `main.js` 是共享热点，涉及窗口和 IPC 的任务必须串行并保留回滚点。
7. `.agent-progress`、`assets/preview` 和运行日志被 gitignore；本报告用哈希清单固化关键证据，原始大文件和日志不作为长期 Git 资产。

## 十、关闭判定与证据索引

| W0 条件 | 判定 | 证据 |
| --- | --- | --- |
| 四个 linked worktree + 主控制仓库建立 | 通过 | `git worktree list --porcelain` |
| integration 精确 Electron 与公共依赖锁 | 通过 | `012e7d6`、`package.json`、`package-lock.json` |
| 离线依赖 dry-run | 通过 | `npm ci --ignore-scripts --dry-run --offline` |
| 基线测试 | 通过 | `node --test`，8/8 |
| Electron snapshot | 通过 | 退出码 0，7/7，见证据清单 |
| Codex 只读审计 | 通过 | `codex-aud-001.md` |
| Claude 只读审计 | 通过 | `claude-aud-001.md` |
| DeepSeek 最终只读审计 | 通过 | `deepseek-aud-002-final.md` |
| DeepSeek 协作写探针 | 通过 | `DEEPSEEK_SMOKE_OK` / `DEEPSEEK_WRITE_PROBE_OK` |
| Claude 协作写探针 | 通过 | `CLAUDE_SETTINGS_ALLOW_OK` / `CLAUDE_WRITE_PROBE_OK` |
| 主控制仓库和四个 linked worktree 无受跟踪脏改动 | 通过 | 各目录 `git status` |
| 产品工具安全门 | 不通过，W1 前置 | 4 P0、7 P1、3 P2 |

机器可读/可比对的证据清单：[`docs/evidence/w0/evidence-manifest.md`](evidence/w0/evidence-manifest.md)。

**W0 最终状态：关闭。**  
**W1 最终状态：允许启动，但只允许契约、窗口、mock Core 和不依赖真实工具能力的实现。**
