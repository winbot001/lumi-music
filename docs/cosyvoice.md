# Lumi Music 3.1 离线普通话合成

灵动岛和桌宠共用同一套朗读音色标识。选择 `CosyVoice · 中文女` 或 `CosyVoice · 中文男` 后，[播放器](../player/lib/voice-worker.js) 传给本地引擎的名称分别为 `中文女` 和 `中文男`。两者都来自 CosyVoice-300M-SFT 原始预设。模块只接收文字，不读取参考音频、话筒、模型密钥和聊天历史，不提供声音克隆。运行时无需网络，没有外部推理服务。

## 分发内容与许可

| 文件或目录 | 作用 | 许可与来源 |
|---|---|---|
| `engine/cosy_worker.py`、`engine/cosy_sft.py`、`tools/cosy-*` 与单元测试 | Lumi 为单条普通话合成实现的协议、推理和构建工具 | 自有代码按 [MIT](../LICENSE-MIT) 发布，分词规则沿用下列 Whisper 许可 |
| `models/cosyvoice/llm.pt`、`flow.pt`、`hift.pt`、`spk2info.pt` | 原始模型权重和说话人预设，未修改文件 | Apache-2.0，见目录内 `LICENSE-APACHE`、`NOTICE.txt` 与[官方模型固定版本](https://huggingface.co/FunAudioLLM/CosyVoice-300M-SFT/tree/fbb71de2afe387ed854eebd80b9f3d078c6b9869)。也可从 [ModelScope](https://www.modelscope.cn/models/iic/CosyVoice-300M-SFT) 获取并校验 |
| `models/cosyvoice/multilingual.tiktoken` 与分词正则 | 多语言 BPE 词表及切分 | [OpenAI Whisper v20240930](https://github.com/openai/whisper/tree/v20240930/whisper) 的 MIT 许可，见 `LICENSE-Whisper` 和 `NOTICE.txt` |
| `cosy-runtime/` | 独立 Windows x64 CPU 解释器、PyTorch 与依赖 | [CPython 3.12.10](https://www.python.org/downloads/release/python-31210/) 许可见 `LICENSE.txt`。第三方组件各自保留 `.dist-info` 中的许可，见 `THIRD-PARTY.txt` 和 `NOTICE.txt`，包括 [PyTorch CPU](https://download.pytorch.org/whl/cpu/torch/) 与 [tiktoken](https://github.com/openai/tiktoken) |

模型结构参考 [CosyVoice](https://github.com/FunAudioLLM/CosyVoice/tree/06becc8476ae40d1cb9afe8143e7311e650a301c)、[Matcha-TTS](https://github.com/shivammehta25/Matcha-TTS/tree/dd9105b34bf2be2230f4aa1e4769fb586a3c824e)。Lumi 直接解析预训练参数，没有随包安装这两个仓库、训练工具或任意 YAML 加载器。分发时保留各层原始许可。完整合成资源合计约 2.17 GB，压缩体积另计。

## 开发日志

- 补齐单句推理链路。文本经 BPE 编码、自回归音频 token 生成、10 步条件流匹配和 HiFT 声码器生成波形。解码缓存注意力的键和值，支持 x86 动态量化的机器会在内存中压缩部分线性层。CPU 推理最多使用 4 个计算线程。
- 首次请求会校验 4 份权重和词表的 SHA-256，再以 `weights_only=True` 和 `mmap=True` 加载。模型路径固定在资源根目录的 `models/cosyvoice` 下，不接受请求中的文件路径、网络地址、音频或附加提示字段。
- [进程协议](../engine/cosy_worker.py) 为 UTF-8 JSON Lines。合成请求示例为 `{"id":"one","text":"请打开音乐播放器。","voice":"中文女"}`。每个音频包包含同一 `id`、`rate=22050` 和 Base64 字段 `pcm`。PCM 为小端有符号 16 位单声道，每帧最多 4410 字节，末帧可不足 100 毫秒。成功以 `{"id":"one","done":true}` 收尾，失败返回 `error` 错误码，不回显原文或本地路径。
- 合成器按句生成，完成一段就分帧传回，多句无需等整个请求完成。首段优先在 15 字内断开，后续每段最多 28 字，输入上限 640 字、48 段、每行 8192 字节。工作线程依次执行，等待队列最多 4 个。收到 `{"id":"one","cancel":true}` 即设置中断标记，播放器也可以直接终止进程并丢弃迟到的数据。
- 每个执行中的请求限时 144 秒，播放器另设总时限。长段落会超时，建议短句朗读。仅做基础停顿和空白处理，缩写、数字、多音字的读法可能有误。音频采样存在随机性，同一句每次时长和波形可能不同。

## 从源码恢复并验证

发行包已带运行时。以下命令供开发者在 Windows x64、PowerShell 7.4 或更高版本中从项目根目录执行。首次构建需联网并有 `uv` 命令，验证命令可以离线执行。构建只往空的 `cosy-runtime`、`models/cosyvoice` 目录和独立缓存写入文件。构建中使用 `uv 0.13.10`，其他版本生成的元数据可能与锁文件不同。

```powershell
# 仅在缺少合成资源的全新源码目录执行。若缓存备齐，可加 -Offline
./tools/cosy-install.ps1

# 已有资源时，检查清单、许可、文件摘要和 CPU 运行时导入
./tools/cosy-install.ps1 -VerifyOnly
./cosy-runtime/python.exe -I -B engine/test_cosy_worker.py
node tools/cosy-smoke.cjs

# 可指定实际交付目录验证打包结果
./tools/cosy-install.ps1 -VerifyOnly -Root 'dist/Lumi Music 3.1/resources/voice'
node tools/cosy-smoke.cjs 'dist/Lumi Music 3.1/resources/voice'
```

构建器用 `tools/cosy-deps.txt` 固定轮子与摘要，使用 `tools/voice-runtime.sha256` 逐个验证交付文件。`-Cache` 可指定独立构建缓存，`-Root` 可指向资源目录。构建目录中另需存在两份 `engine/cosy_*.py` 才能运行集成测试。退出后保留缓存用于 `-Offline`，发行包只取上表的运行文件和各自许可。

## 踩坑记录及验证结果

1. **单行管道能返回不等于长连接可用。** Windows 上在工作线程首次导入 PyTorch 时，NumPy 原生扩展可能与主线程阻塞读入标准输入相互等待。将原生模块导入移到主线程、开始读管道之前。权重仍延迟到合法请求后加载。`tools/cosy-smoke.cjs` 在同一进程连续发送三条请求，覆盖男女声切换和多句合成。
2. **Python 运行时隔离。** 识别和合成需要不同的 NumPy 构建。将两个解释器及依赖分开，显式写入 `python312._pth`，使用 `-I -B` 避免加载用户包和生成字节码。构建工具移除开发库、测试目录及引用本机解释器路径的命令行入口。`tools/cosy-record.txt` 仅保留首次构建时被裁剪的 6 个启动器的历史元数据，避免跨路径构建导致 `RECORD` 摘要漂移。交付文件本身另行逐字节校验。
3. **分模块核对数值。** 对长度 49 和 64 的两组输入，将本地流匹配估计器与上游 `flow.decoder.estimator.fp32.onnx` 对比，平均绝对误差约为 `6.34e-6` 和 `4.61e-6`，最大约 `4.21e-5`。该检查仅覆盖估计器，ONNX 对照模型不进入发行包。
4. **无声联调。** 11 个协议单元测试通过。一次 Node 冷启动到首帧约 7.6 秒，同一进程后两轮首帧约 1.4 秒、2.3 秒。另一次通过本机 SenseVoice 回识「请打开音乐播放器」「现在开始专注」「你好，今天是星期五。请打开音乐播放器」三组输出，文字一致，标点有变化。其他样句曾有近音偏差。数据来自开发机，未试听、未开麦，不能据此认定主观音质或所有机器的性能。

5. **验证实际打包目录。** 在本机对 `dist/Lumi Music 3.1/resources/voice` 逐项核验，4540 份合成资源与原始清单全部相符，两个引擎脚本与源码一致。重新启动该目录的独立解释器后，三轮合成分别返回 18、11、33 帧，首帧耗时约 7.07、1.73、2.60 秒。该检查直接经过播放器的进程适配层，不会触发桌面界面或真实设备。
