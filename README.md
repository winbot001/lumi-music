# Lumi Music 3.1

Windows x64 便携播放器。主窗口保留曲库、黑胶唱盘、64 条环形频谱、双行歌词、专注计时、桌宠和 AI 聊天。新增的 Rust 灵动岛悬浮条直接读取播放状态和五段频谱，通过本机语音控制播放器或填写聊天草稿。

[使用说明](docs/使用说明.txt) · [中文语音](docs/voice.md) · [开发与踩坑记录](docs/development.md) · [分模块许可](LICENSES.md)

![收起状态](docs/preview/mini.png)

![展开的播放器](docs/preview/player.png)

图中原生窗口由程序以演示数据离屏绘制。[语音预览](docs/preview/voice.png) · [主窗口黑胶盘实测截图](docs/preview/vinyl.png)

## 运行

解压整个 Windows 包，双击 `Lumi Music.exe`。点击顶部悬浮条的标题展开，拖动标题移动。可在「设置 → 播放器 → 灵动岛悬浮条」或托盘切换。可执行文件旁的 `lumi-island.exe` 由主进程启动。无需单独运行它。

悬浮条内按住说话，松开后确认。支持上一首、下一首、暂停播放、继续播放、开始专注、暂停专注、继续专注、打开主窗口。其他内容可试听或填入可编辑草稿。离线语音包随便携版提供，无需单独配置语音 API 密钥。

在「设置 → AI 与搜索 → 本地语音」开启语音输入。按需打开「你好露米」，稍停再说口令。设置中的「桌宠 → 共享音色」同时控制灵动岛和桌宠。可选本机中文声音、CosyVoice 中文女声或男声。开启桌宠朗读和逐句朗读后，支持流式输出的对话模型可以边回答边朗读。

[本地语音设置预览](docs/preview/voice-settings.png) · [语音确认预览](docs/preview/voice-review.png) · [离线识别](docs/recognition.md) · [离线合成](docs/cosyvoice.md)

3.1 与 3.0 共用 `%APPDATA%\Lumi Music 3.0`。请先从托盘退出 3.0。当前 Windows 账户可继续使用原有配置、曲库与历史记录。主窗口原有 AI 与在线功能仍需自行配置相关服务。应用同时运行时，系统媒体键可能被其他实例占用。此版使用开发者自签名，其他机器可能显示未知发布者。请核对来源和哈希，遵守设备运行策略。

## 工作区

- [lumi-island](crates/lumi-island/src/main.rs) 组合原生窗口和业务交互。窗口不主动抢焦点，折叠状态由 Win32 区域裁剪，空白像素不会形成整块遮挡。
- [lumi-platform](crates/lumi-platform/src/lib.rs) 管理 Win32 句柄、鼠标捕获、DPI 和工作区。点击标题可在动画过程中反向切换。
- [lumi-compose](crates/lumi-compose/README.md) 使用 Windows.UI.Composition、Direct2D、DirectWrite 和 WIC。系统不支持背景画刷时仍可绘制。
- [lumi-motion](crates/lumi-motion/src/lib.rs) 提供临界阻尼弹簧，在系统禁用窗口动画时直接到达目标。
- [lumi-core](crates/lumi-core/src/lib.rs) 负责 UTF-8 JSONL 快照、命令白名单和精确中文口令。
- [lumi-voice](docs/voice.md) 保留旧主机兼容实现。3.1 正常运行时使用 [语音会话](player/lib/voice-studio.js) 统一处理按键、唤醒、预览、确认和试听。
- [player](player/README.md) 是 Electron 45.8.2 播放器，主进程管理本地子进程管道，继续持有播放队列、专注计时和个人配置。原生进程没有通用系统命令入口。

## 从源码构建

准备 Windows x64、Rust MSVC 工具链、Visual Studio C++ Build Tools、Windows SDK 签名工具、Node.js 24、uv 0.13.10 和 PowerShell 7.4+。Cargo 依赖版本以 Cargo.lock 为准。下列命令在项目根目录的 PowerShell 中运行。

```powershell
cargo fetch --locked
cargo build --locked --release
cargo test --locked --workspace
Push-Location player
node --test
Pop-Location
```

完整便携包复用 [2.1 Motion Windows 发行包](https://github.com/winbot001/lumi-music/releases/tag/v2.1.0) 中已校验的 Electron 45.8.2 运行库和六份原签名助手。将环境变量指向解压后包含旧主程序的目录。请勿将旧程序目录作为输出。还需要 winCodeSign 2.6.0 中的 rcedit-x64.exe。脚本会核对模板、资源与工具摘要。示例路径仅供替换。

```powershell
# 初次准备语音运行库和权重需要网络，缓存准备好后各脚本可用 -Offline
./tools/recognition-install.ps1
./tools/cosy-install.ps1
$env:LUMI_MOTION_RUNTIME='D:\BuildInputs\Lumi Music Motion'
./tools/build.ps1 -Offline -RcEdit 'D:\BuildInputs\rcedit-x64.exe'
./tools/archive.ps1
```

默认本地构建不签名。只有显式传 `-Sign` 时才调用已有代码签名证书，可通过 `LUMI_SIGN_THUMBPRINT` 指定本机签名身份。脚本不安装证书。成品在 `dist` 下。源码包包含原样签名的本机语音助手，保留二进制换行规则，不能在编译后改动对应脚本。

隐藏窗口、语音环境与播放器回归见[开发日志](docs/development.md)。运行主播放器和真实语音时以本机设备与 Windows 权限为准。
