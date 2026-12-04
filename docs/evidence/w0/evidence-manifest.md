# W0 Evidence Manifest

> 版本：v1.0  
> 日期：2026-12-04  
> 代码基线：`integration/lumi-2@012e7d6`  
> 用途：把 gitignore 中的运行产物、探针和审计报告固定为可复核的哈希引用

## 1. 环境与命令

| 项 | 值 |
| --- | --- |
| 主机时区 | `Asia/Shanghai` |
| Node | `v24.22.3` |
| npm | `11.19.1` |
| Electron | `37.10.3` |
| integration HEAD | `012e7d6d16f0663eb1f383f273edc376efb0a38e` |
| `package-lock.json` | 31,650 bytes，SHA256 `ba3c16eb8c63fabcc13679f8c80597f4b6bf371ee0bdfb0ee4e9c80db4622314` |

执行结果：

```text
node --test
tests 8
pass 8
fail 0
exit 0

npm ci --ignore-scripts --dry-run --offline
up to date in 489ms
exit 0
```

## 2. Electron snapshot

运行目录：

```text
F:\VS_t\.agent-progress\w0-snapshot-20261204-133945
```

命令形态：

```powershell
& 'F:\VS_t\Lumi-worktrees\integration\node_modules\electron\dist\electron.exe' `
  . --snapshot --no-sandbox `
  --user-data-dir='F:\VS_t\.agent-progress\w0-snapshot-20261204-133945'
```

运行结果：

| 项 | 值 |
| --- | --- |
| 退出码 | `0` |
| stdout | 167 bytes，SHA256 `82a0e737eae0a49fcb58bb8a82e1f466e28b3c703b07a37cb34ede4942575b62` |
| stderr | 0 bytes，SHA256 `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| 截图 | 7/7 |

stdout 顺序：

```text
[snapshot] player-home
[snapshot] player-nowplaying
[snapshot] player-search
[snapshot] player-library
[snapshot] pet-sleep
[snapshot] pet-wake
[snapshot] pet-dance
```

## 3. 截图校验

文件目录：`F:\VS_t\Lumi-worktrees\integration\assets\preview\`

| 文件 | 字节 | 宽 × 高 | SHA256 |
| --- | ---: | ---: | --- |
| `player-home.png` | 339,329 | 612 × 1050 | `9706c30013f349b0b6d4bf9457ab5706e1df42a9343ccd05f1cd4034325273f5` |
| `player-nowplaying.png` | 347,144 | 612 × 1050 | `066f790aa42d20c32d3402b698c1274eaf6f3253c3add8ea847fc5c15eed0b7e` |
| `player-search.png` | 215,364 | 612 × 1050 | `1261a8d9e792770180f7911509b37a1830e5362f96d909b89b0e57828d9484fa` |
| `player-library.png` | 219,359 | 612 × 1050 | `9d3a6bc04c8fc3b1466cde96fc6ba5354976d9aef68ca03f3edf042802b423e8` |
| `pet-sleep.png` | 49,657 | 318 × 324 | `91ddcf4a8b62cfece774baf7843c79c62001fd7be94fd7f82bbcb5d05aac8046` |
| `pet-wake.png` | 60,740 | 318 × 324 | `801f8103f64b42628e291ac12751d74129f54e6c52c7163602ad06283fcaef4e` |
| `pet-dance.png` | 61,914 | 318 × 324 | `58ca540883e4787007a1fa483ee82fee080b8bbfa5fce1fdfa8ec194ab6669fa` |

复核方式：

```powershell
$files = Get-ChildItem assets\preview\*.png | Sort-Object Name
Add-Type -AssemblyName System.Drawing
foreach ($f in $files) {
  $img = [System.Drawing.Image]::FromFile($f.FullName)
  [pscustomobject]@{
    Name = $f.Name
    Bytes = $f.Length
    Width = $img.Width
    Height = $img.Height
    SHA256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $f.FullName).Hash.ToLower()
  }
  $img.Dispose()
}
```

限制：

- 这是一次成功快照和产物哈希证据，不是像素级视觉断言。
- `assets/preview/` 和 `.agent-progress/` 被 gitignore；因此清单提交哈希，避免把大量易变运行产物写入 Git。
- 截图哈希对应 2026-12-04 13:39–13:40 的成功运行；若后续重新生成，需新增运行记录，不能覆盖本清单事实。

## 4. 三路审计证据

| 证据 | 位置 | 字节 | SHA256 | 结论 |
| --- | --- | ---: | --- | --- |
| Codex 主控审计 | `F:\VS_t\Lumi-worktrees\codex\.agent-progress\codex-aud-001.md` | 10,346 | `9b456486ea1f55919a506e09b9900aae5fc42c122f026767be104f7a21e516ab` | 完成 |
| Claude 表现层审计 | `F:\VS_t\Lumi-worktrees\claude\.agent-progress\claude-aud-001.md` | 7,867 | `63873095eed1da7e7db411629f4d5e3e779d706ee493ec8795e057335ec8e116` | 完成 |
| DeepSeek 最终审计 | `F:\VS_t\Lumi-worktrees\deepseek\.agent-progress\deepseek-aud-002-final.md` | 22,795 | `41c8315076880833d0cef77dca1c260cef9e8b98b5dd9411c1bace3f63ccd712` | 完成 |
| Claude W0 独立复核 | `F:\VS_t\Lumi-worktrees\claude\.agent-progress\claude-w0-closure-review.md` | 28,005 | `28270d8a46501169c24a33489a318cf22d1ec01aef10201d86a67365288697b7` | 完成；其过期 D1 已由 DeepSeek 最终报告解决 |

DeepSeek 最终审计摘要：

```text
P0 = 4
P1 = 7
P2 = 3
测试缺口 = 10 类
W0 只读审计门 = 通过
产品工具能力门 = 不通过
```

## 5. Agent 协作探针

| Agent | 证据 | 字节 | SHA256 | 输出 |
| --- | --- | ---: | --- | --- |
| Claude Code | `claude-settings-allow-probe.md` | 64 | `e2f0dfdf160c1147c95d2622bb6865a9613fe139d3448adbd1f5be4c352c3c93` | `CLAUDE_SETTINGS_ALLOW_OK` |
| Claude Code | `claude-write-probe.md` | 60 | `67d4b9136a05aac4d4b6dd25a54bb176d8ad70c3f6cd61bd24da4386a4c8a258` | `CLAUDE_WRITE_PROBE_OK` |
| DeepSeek Harness | `deepseek-smoke.md` | 176 | `ed159ab1d9f0118a26494221b4be310a5e6673e621d34b7b3d72d21e7a71557c` | `DEEPSEEK_SMOKE_OK` |
| DeepSeek Harness | `deepseek-write-probe.md` | 40 | `1f898fb6ed1718d188ef497f94cc886b06b6ff23287a3a75ad56b17e1c31ccb9` | `DEEPSEEK_WRITE_PROBE_OK tool=file-write` |

探针范围：

- Claude Code 使用用户级显式 allow：`Write`、`Bash`、`PowerShell`；保留 `dontAsk`；未启用 bypass。
- DeepSeek 的 32K 单次输出上限已修复为 64K；最终审计成功。
- 探针只证明指定 worktree 的 `.agent-progress/` 可写，不证明生产工具权限安全。

## 6. Git 事实

W0 关闭时要求：

```text
integration/lumi-2 = 012e7d6 + 本目录文档合并提交
task/codex-con-001 = 026382b
task/claude-aud-001 = a8260d4
task/deepseek-aud-001 = a8260d4
```

`026382b` 是 W1 契约分支，包含 10 类事件 Schema、12 表情、3 形态、11 部位、28 动作和审批/Agent 状态约束，测试 15/15；W0 不自动把它合入 `master`。

每个 worktree 的最终分支、HEAD、clean 状态应在关闭时用以下命令复核：

```powershell
git worktree list --porcelain
git -C F:\VS_t\LumiMusic status --short --branch
git -C F:\VS_t\Lumi-worktrees\integration status --short --branch
git -C F:\VS_t\Lumi-worktrees\codex status --short --branch
git -C F:\VS_t\Lumi-worktrees\claude status --short --branch
git -C F:\VS_t\Lumi-worktrees\deepseek status --short --branch
```

## 7. 证据边界

本清单证明：

- W0 环境在本机 integration worktree 可运行。
- 三路只读审计均已完成。
- DeepSeek 和 Claude 的最小写入通道可用。
- 4 个 P0、7 个 P1、3 个 P2 和 10 类测试缺口已被识别。

本清单不证明：

- 干净 CI 或外部 Windows 安装环境可复现。
- 截图视觉像素完全正确。
- 生产 IPC、Agent Core、SQLite 和 MCP 已安全。
- Agent 已获得生产文件、命令、网络或 MCP 权限。
- Codex 契约分支已经合入或完成独立评审。

W1 必须在关闭 4 个 P0 后，才允许进入真实工具能力实现。
