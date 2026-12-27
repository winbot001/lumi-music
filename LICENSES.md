# Lumi Music 3.0 分模块授权

下列许可适用于 Lumi Music 项目贡献者有权授权的源码。每个 Rust 模块的 Cargo.toml 声明 SPDX 表达式，随模块附完整许可。MIT OR Apache-2.0 表示使用者可任选其中一种。

| 模块 | 范围 | SPDX |
|---|---|---|
| crates/lumi-core | 播放快照、消息校验、口令映射 | MIT |
| crates/lumi-island | 悬浮条界面及交互 | MIT |
| crates/lumi-platform | Win32 窗口、输入、DPI | MIT |
| crates/lumi-compose | Composition、Direct2D、DirectWrite、WIC | MIT OR Apache-2.0 |
| crates/lumi-motion | 临界阻尼弹簧 | MIT OR Apache-2.0 |
| crates/lumi-voice | WASAPI、停顿检测、识别与试听适配 | MIT OR Apache-2.0 |
| player | 主播放器自有 JS、CSS、HTML、脚本与测试，沿用原包声明 | MIT |
| tools 与根目录 | 本项目构建脚本、Lumi 语音助手、项目文档 | MIT |

完整条款见 [LICENSE-MIT](LICENSE-MIT) 和 [LICENSE-APACHE](LICENSE-APACHE)。项目标识、图标、封面、桌宠美术、视频、Friction 工程等非代码资源未纳入上述源码许可。第三方素材与商标的权利归其各自持有人。软件不附带用户歌曲、语音模型、聊天记录或个人配置。

## 来源与第三方声明

- [Smooth 工作区](https://github.com/fursonek/smooth/tree/f8599a83c7216d11eca02cb884f4af203839281f) 作为模块组织与 Windows 原生合成思路参考。Lumi 自行实现窗口、绘制、运动和业务逻辑，未引入其源码或二进制文件。
- [Wingmode 语音模块](https://github.com/fursonek/wingmode/tree/51cad11578a1e890b2c25b1bb39ef0e854e10331/crates/wingmode-voice) 作为按住说话和端点检测交互参考。Lumi 独立实现本地语音流程，未引入 Wingmode 源码、Parakeet 权重或 sherpa-onnx 运行时。
- Rust 依赖逐版本原始声明见 [THIRD-PARTY-RUST.txt](THIRD-PARTY-RUST.txt)，由 tools/licenses.ps1 根据 Cargo.lock 生成。二进制包保留 Electron 的 LICENSE 及 LICENSES.chromium.html。Windows 组件由用户系统提供。
