# Lumi Music 3.1 播放器

Windows 音乐空间、曲库工作台与 AI 桌面伴侣。3.0 在原有播放器、桌宠和 Friction 动效上加入 Rust 原生灵动岛悬浮条，保留黑胶盘的 64 条环形频谱。

[3.1 开发日志与踩坑记录](../docs/development.md) · [本地语音说明](../docs/voice.md) · [分模块许可](../LICENSES.md) · [Friction 工程说明](art/friction/README.md)

完整解压后运行 `Lumi Music 3.1\Lumi Music.exe`。请将同目录的 `lumi-island.exe` 和资源文件一起保留。首次启动默认显示悬浮条，可在 **设置 → 播放器 → 灵动岛悬浮条** 或托盘菜单中切换。锁屏或开启全屏抑制后，悬浮条会在相应场景暂时隐藏。

![动效预览](docs/motion-showcase.png)

## 功能
- 悬浮条可切歌、暂停、收藏、开关歌词、控制专注计时和打开主播放器。五段频谱直接取自现有音频分析器。
- 按住说话后先检查识别结果。点确认才会执行已匹配的精确口令。其他文本可以填入可编辑的聊天草稿，发送需要再操作一次。
- 保留多会话对话、计划预览与确认、可选加密历史、提醒和任务中心，以及原有桌宠动作、玻璃材质和动效。

## Windows x64 运行
本版采用 Electron 45.8.2。开发时请安装 Node.js 与 npm，在本目录运行以下命令。

```powershell
npm install
npm test
npm start
```

3.1 延续 3.0 的 Windows 配置目录 `%APPDATA%\Lumi Music 3.0`，与 2.1 隔离。首次启动不会自动复制旧配置、曲库、记忆或密钥。无模型配置也可使用本地能力。

## 打包
请先按照 [项目构建步骤](../README.md) 准备语音模型和运行库。完整构建需 Windows x64、PowerShell 7、Rust 工具链、已校验的 Electron 45.8.2 运行时和 winCodeSign 2.6.0 的 rcedit。开发环境直接运行 npm start 时，若 Electron 可执行文件旁没有原生程序，播放器会禁用悬浮条开关。
```powershell
$env:LUMI_MOTION_RUNTIME = '完整解压的 2.1 Motion 程序目录'
npm run build
```
完整构建入口见 [根目录构建脚本](../tools/build.ps1)。播放器内的 2.1 旧脚本仅用于追溯。

## 项目结构
- `main.js`、`preload.js` 管理 Electron 主进程、子进程生命周期和受限 IPC。
- `lib/native-island.js` 负责 JSONL 通信与命令校验。
- `renderer/`、`assets/` 包含播放器、桌宠 UI 和媒体资源。
- `tests/`、`tools/` 包含自动化测试和构建工具。

## 验收
播放器的 3.0 回归范围见 [开发日志](docs/3.0-native-island.md)。历史记录见 [2.1 Motion 验收](docs/2.1-motion.md)。

## License
播放器自有代码使用 MIT 许可。媒体素材及其他模块的许可范围见 [分模块许可](../LICENSES.md)。


### 2.1 沿用的音频与桌宠拖动修复
- 不支持或损坏的音频默认跳过。全队列无可播放音源时停止，不自动重试权限拦截或主动取消。
- 桌宠拖动采用独立 16ms 更新，跳过重复位移并固定名义尺寸，松手保存最终位置。
- 当时使用合成损坏文件、静音样本及测试窗口完成回归，未测试用户音频。
