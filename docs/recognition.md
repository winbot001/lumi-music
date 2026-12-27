# Lumi Music 3.1 离线语音输入

识别服务按请求进入唤醒或听写模式。在唤醒模式说「你好露米」，稍停后说「暂停播放」。也可以直接开始听写。建议等界面显示已唤醒再说指令，因为识别从唤醒成功后的下一块音频开始，连读过快可能截掉指令开头。

## 分工与接口

[识别适配器](../engine/recognition.py) 只接收进程内传入的音频，不打开录音、播放设备或网络连接，也不把音频和文字写入文件。它与 [本地服务](../engine/service.py) 均使用 CPU 推理，输入为 16 kHz 单声道小端有符号 PCM16。服务通过逐行 JSON 接收每块最多 8192 字节原始音频的 Base64 编码。只允许一个活动会话。

| 阶段 | 入口 | 行为 |
|---|---|---|
| 初始化 | `Recognizer(models_dir).boot()` | 检查资源路径及唤醒词音素，载入三个模型。缺失资源报错，由上层提示。 |
| 唤醒 | `listen(pcm16_bytes)` | WenetSpeech Zipformer KWS 持续接收音频。命中返回「你好露米」，其他情况返回空串。关键词权重 1.0，阈值 0.25，尾部空白数 1。 |
| 开始 | `begin()` | 重置旧会话，最多预留 30 秒音频。听写与唤醒互斥。 |
| 断句与预览 | `feed(pcm16_bytes)` | 返回 `speech`、`ended` 和可选 `partial`。Silero VAD 每 512 个采样点判断一次，阈值 0.5，最少 160 毫秒语音，静音达到 850 毫秒断句。 |
| 完成或取消 | `finish()` 或 `reset()` | 手动停止或自动断句后，前者给出整句中文，后者丢弃当前会话。适配器清零已用的听写缓冲区并释放引用。 |

SenseVoiceSmall INT8 使用两个推理线程、中文模式和逆文本规范化。它是整段识别模型。预览是在检测到语音且累计约 850 毫秒后第一次重识别已有音频，后续间隔取 1 秒与累计时长的四分之一中较大者。预览可能被修正，只有最终结果可进入指令路由。服务在前 7 秒没有检测到人声时返回空结果，单次听写最多 30 秒，输出最多 220 个字符。

## 从源码恢复运行时

使用 Windows x64、PowerShell 7 和系统的 `tar.exe`。从仓库根目录执行以下命令。便携包已带齐资源时只需验证。构建脚本不修改全局 Python，也不调用系统 pip。

```powershell
# 检查现有目录的关键模型与许可摘要、唤醒词和 Python 依赖版本
pwsh -NoProfile -File .\tools\recognition-install.ps1 -VerifyOnly

# 首次构建时从上游下载，只向空的 runtime、models/kws、models/sensevoice、models/silero 写入
pwsh -NoProfile -File .\tools\recognition-install.ps1 -Cache .\build\recognition-cache

# 已有完整缓存时，可在另一个空目录离线重建
pwsh -NoProfile -File .\tools\recognition-install.ps1 -Offline -Cache .\build\recognition-cache -Root .\build\recognition-rebuilt
```

[安装脚本中的下载清单](../tools/recognition-install.ps1) 固定模型版本、来源 URL、目标文件和各下载项的 SHA-256。下载与读取缓存都校验摘要，失败时停止。若缓存损坏，请换一个空缓存重新获取，不要跳过校验。嵌入式解释器通过 `python312._pth` 加载随包标准库、依赖和相邻的 `engine` 目录。重建目录只包含识别依赖，发布时还需保留程序源码和下述许可文件。

## 模块许可和来源

项目自有的识别适配器、测试、构建脚本按 [MIT](../LICENSE-MIT) 分发。第三方模型、运行时及其组件各自适用下列条款。重新打包时保留署名、原许可及相应第三方声明。

- SenseVoiceSmall by FunAudioLLM / FunASR, Alibaba Group. [Original model](https://huggingface.co/FunAudioLLM/SenseVoiceSmall) · [FunASR Model License v1.1 and SenseVoiceSmall clarification](https://github.com/QwenAudio/SenseVoice/blob/995f3f014d60436dd3f0272b1cad4daa6a46d35c/MODEL_LICENSE.md)
- 中文听写使用 [sherpa-onnx 的 2024-07-17 INT8 转换包](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2) 中的模型和词表。保留 `models/sensevoice/LICENSE` 和中英文 `models/sensevoice/MODEL_LICENSE.md`。
- 语音活动检测使用 [Silero VAD ONNX](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx)。[Silero Team 的 MIT 许可](https://github.com/snakers4/silero-vad/blob/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/LICENSE) 位于 `models/silero/LICENSE`。
- 唤醒使用 [pkufool 的 WenetSpeech Zipformer 3.3M 模型](https://www.modelscope.cn/models/pkufool/sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01/summary)，模型卡声明 Apache-2.0。保留 `models/kws/UPSTREAM.md` 和 `models/kws/LICENSE`。三个 INT8 文件来自 `epoch-12-avg-2-chunk-16-left-64`，仅缩短文件名，参数未改动。自有 `keywords.txt` 使用 `n ǐ h ǎo l ù m ǐ @你好露米`。
- [CPython 3.12.10 embeddable amd64](https://www.python.org/downloads/release/python-31210/) 使用 PSF 许可及随附组件条款，见 `runtime/LICENSE.txt`。[NumPy 2.2.6](https://pypi.org/project/numpy/2.2.6/) 使用 BSD-3-Clause，OpenBLAS 等随附组件条款见 `runtime/Lib/site-packages/numpy-2.2.6.dist-info/LICENSE.txt`。
- [sherpa-onnx 2.0.4](https://pypi.org/project/sherpa-onnx/2.0.4/) 与 [sherpa-onnx-core 2.0.4](https://pypi.org/project/sherpa-onnx-core/2.0.4/) 采用 Apache-2.0，见 `runtime/Lib/site-packages/sherpa_onnx-2.0.4.dist-info/licenses/LICENSE`。[ONNX Runtime 1.28.2](https://github.com/microsoft/onnxruntime/blob/v1.28.2/LICENSE) 采用 MIT，见 `runtime/onnxruntime-LICENSE`，其组件声明见 `runtime/onnxruntime-ThirdPartyNotices.txt`。

## 开发和复验记录

```powershell
# 无需合成语音。4 项基础测试，依赖语音样本的 4 项跳过
.\runtime\python.exe -I -B -u .\engine\test_recognition.py

# 需 Windows PowerShell 5.1 x64 和已安装的 zh-CN SAPI 音色
powershell.exe -NoProfile -NonInteractive -File .\tools\recognition-test.ps1
```

- 集成了中文唤醒、静音断句、识别预览和整句解码。用嵌入式 Python 离线运行 [8 项测试](../engine/test_recognition.py) 均通过。在包含中文和空格的另一目录下重跑也全部通过。空目录离线重建出的 965 个运行时文件、13 个模型和声明文件与原目录逐文件摘要一致。
- [测试脚本](../tools/recognition-test.ps1) 将七段系统合成语音直接写到临时 WAV，测试后清除。三段含唤醒词的音频均命中，另外四段和静音均未命中。服务实际处理「你好露米。暂停播放。」得到唤醒事件和「暂停播放」最终文本。测试未使用真实麦克风或扬声器，未分发系统音色或测试音频。
- 结果只覆盖合成样本，不能据此估计真实环境的误唤醒率、远场效果或口音适应性。仍需在目标设备上验证真人连读、外放回声、噪声和长时间待机。

## 踩坑记录

- 采集块长度不一定是 512 个采样点的整数倍。丢掉每块尾部会造成断句错位，改为保留尾部与下一块拼接。手动停止时只给检测器补零，识别器接收原始有效音频。
- 同名唤醒模型的不同下载包内容与授权附件可能不同。本次按发布者模型卡确认来源，固定文件版本与摘要，保留原始模型说明。SenseVoiceSmall 的模型条款另附，不能只保留推理库的许可。
- 嵌入式 Python 默认模块路径有限。将包内依赖和引擎路径写入 `python312._pth`，用 `-I -B` 隔离用户 Python 环境并避免生成缓存。下载阶段使用 PowerShell 的系统 HTTPS 设置，正式运行无下载步骤。
- 受限会话中，Windows SAPI 的 `GetInstalledVoices()` 可能抛出空引用异常。此时先运行不依赖 SAPI 的基础测试，再在有权限读取已安装中文音色的 Windows 会话运行完整测试。另以 90 秒静音 PCM 接合成唤醒词做补充验证，静音期间无触发，之后正常唤醒。
