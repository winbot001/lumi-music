# Lumi Music 3.1 分模块授权

下列许可适用于 Lumi Music 项目贡献者有权授权的源码。每个 Rust 模块的 Cargo.toml 声明 SPDX 表达式，随模块附完整许可。MIT OR Apache-2.0 表示使用者可任选其中一种。

| 模块 | 范围 | SPDX |
|---|---|---|
| crates/lumi-core | 播放快照、消息校验、口令映射 | MIT |
| crates/lumi-island | 悬浮条界面及交互 | MIT |
| crates/lumi-platform | Win32 窗口、输入、DPI | MIT |
| crates/lumi-compose | Composition、Direct2D、DirectWrite、WIC | MIT OR Apache-2.0 |
| crates/lumi-motion | 临界阻尼弹簧 | MIT OR Apache-2.0 |
| crates/lumi-voice | 兼容旧主机的 WASAPI、识别与试听适配 | MIT OR Apache-2.0 |
| crates/lumi-island/src/speech.rs 与 crates/lumi-core | 共享语音状态、指令、试听与取消协议 | MIT |
| engine/recognition.py 与 engine/service.py | SenseVoice 识别、Silero 断句、唤醒及进程协议的 Lumi 适配代码 | MIT |
| engine/cosy_sft.py 与 engine/cosy_worker.py | Lumi 的 CPU 推理适配、预置音色和分段传输代码 | MIT |
| player/renderer/voice-aec.js 与 voice-worklet.js | 播放参考回声消除、同步采样与静音输出 | MIT |
| player/lib/voice-studio.js、voice-worker.js 与 renderer/voice-*.js | 逐句朗读、共享会话和声音控制 | MIT |
| player | 主播放器自有 JS、CSS、HTML、脚本与测试，沿用原包声明 | MIT |
| tools 与根目录 | 本项目构建脚本、Lumi 语音助手、项目文档 | MIT |

完整条款见 [LICENSE-MIT](LICENSE-MIT) 和 [LICENSE-APACHE](LICENSE-APACHE)。项目标识、图标、封面、桌宠美术、视频、Friction 工程等非代码资源未纳入上述源码许可。第三方素材与商标的权利归其各自持有人。便携包附带下列语音模型及运行环境。包内没有用户歌曲、模型密钥、聊天记录或个人配置。

## 语音模型、数据与第三方运行库

以下路径在便携包内相对于 `resources/voice/`，在完整构建目录内相对于项目根目录。分发时请连同各目录的许可、版权、声明和来源一起保留。源码包提供已固定来源和摘要的重建脚本，不内嵌权重。上表的 MIT 范围限于 Lumi 自有代码。

| 组件 | 原始条款及随包位置 |
|---|---|
| [SenseVoiceSmall](https://huggingface.co/FunAudioLLM/SenseVoiceSmall) 中文 INT8 | FunASR Model License v1.1 及 SenseVoiceSmall 专项说明，见 `models/sensevoice/MODEL_LICENSE.md` 和 `LICENSE` |
| [Silero VAD](https://github.com/snakers4/silero-vad) | MIT，见 `models/silero/LICENSE` |
| [WenetSpeech Zipformer 3.3M 唤醒模型](https://www.modelscope.cn/models/pkufool/sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01/summary) | Apache-2.0，见 `models/kws/UPSTREAM.md`、`LICENSE`。自有唤醒短语文件采用 MIT |
| [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 与 core 2.0.4 | Apache-2.0，见 `runtime/Lib/site-packages` 对应 dist-info/licenses |
| ONNX Runtime | MIT 和随附组件条款，见 `runtime/onnxruntime-LICENSE` 及 `onnxruntime-ThirdPartyNotices.txt` |
| [CosyVoice-300M-SFT](https://huggingface.co/FunAudioLLM/CosyVoice-300M-SFT) | Apache-2.0，见 `models/cosyvoice/LICENSE-APACHE`、`NOTICE.txt`。Whisper 多语分词表保留 MIT 的 `LICENSE-Whisper` |
| 嵌入式 CPython 3.12.10 | PSF 及所附组件条款，见 `runtime/LICENSE.txt` 和 `cosy-runtime/LICENSE.txt` |
| PyTorch CPU、NumPy 及依赖 | 分别保留原始许可。见 `cosy-runtime/NOTICE.txt`、`THIRD-PARTY.txt` 及两个运行目录的各 dist-info 目录 |
| Web Audio 与浏览器回声消除 | 由 Electron / Chromium 提供，随应用保留 Chromium 声明。系统中文语音和 Windows 接口由操作系统提供 |

SenseVoiceSmall by FunAudioLLM / FunASR, Alibaba Group. [Original model](https://huggingface.co/FunAudioLLM/SenseVoiceSmall) · [FunASR Model License v1.1 and SenseVoiceSmall clarification](https://github.com/QwenAudio/SenseVoice/blob/main/MODEL_LICENSE.md)

项目内可查 [识别依赖与来源](docs/recognition.md) 和 [合成依赖与来源](docs/cosyvoice.md)。

## 来源与第三方声明

- [Smooth 工作区](https://github.com/fursonek/smooth/tree/f8599a83c7216d11eca02cb884f4af203839281f) 作为模块组织与 Windows 原生合成思路参考。Lumi 自行实现窗口、绘制、运动和业务逻辑，未引入其源码或二进制文件。
- [Wingmode 语音模块](https://github.com/fursonek/wingmode/tree/51cad11578a1e890b2c25b1bb39ef0e854e10331/crates/wingmode-voice) 作为按住说话和端点检测交互参考。Lumi 独立实现本地语音流程，未引入 Wingmode 源码或 Parakeet 权重。3.1 单独引入 sherpa-onnx 推理库，许可如上。
- Rust 依赖逐版本原始声明见 [THIRD-PARTY-RUST.txt](THIRD-PARTY-RUST.txt)，由 tools/licenses.ps1 根据 Cargo.lock 生成。二进制包保留 Electron 的 LICENSE 及 LICENSES.chromium.html。Windows 组件由用户系统提供。
