# Lumi Music 2.1 · 开发候选

Windows 音乐空间、曲库工作台与 AI 桌面伴侣。此候选分支保留原 master/2.0，不覆盖旧版用户数据。

## 功能
- **大脑**：本地精确命令、文字模型对话、多会话、多步计划、预览确认、取消和真实执行回执。
- **手和眼睛**：播放器、授权文本目录、公开网页、选择窗口一次性观察、特定 UI Automation 控件、本地中英文 OCR；只有明确批准的选定文字发送给配置模型。
- **记忆**：本地事实与偏好、检索、更正删除、可选加密聊天历史。
- **主动性**：提醒、定时检查、条件监控、任务中心、暂停和免打扰。应用关闭期间不会继续检查。
- **声音与身体**：独立语音服务、Windows 中文离线识别、朗读停止、动作表情及状态联动。录音和自动朗读默认关闭。
- 三种界面共用播放器状态、四种玻璃材质；使用合法授权的音乐来源。

## Windows x64 运行
候选默认采用 Electron 45.8.2（37.10.3 为回退基线）。安装 Node.js 与 npm，在本目录运行：

```powershell
npm install
npm test
npm start
```

候选使用独立用户数据目录，不自动导入旧配置、曲库、记忆或密钥。模型和独立语音配置在应用设置中填写；不要把密钥放入 Git。无模型配置也可使用本地能力。

## 打包
构建脚本验证官方运行时与签名；签名证书由构建者配置，不包含私钥。Electron 45 构建需提供官方、已校验的运行时目录与 ZIP：
```powershell
powershell -NoProfile -File tools/build.ps1 -RuntimeTarget electron45 -ElectronDist "<verified dist>" -ElectronArchive "<verified official electron-v45.8.2-win32-x64.zip>"
```
本机正常应用数据目录独立启动已验证；个别项目执行环境可能出现启动异常。不修改 Windows 安全策略绕过该问题。正式发行还需要在目标环境验收。

## 项目结构
- `main.js`、`preload.js`：Electron 主进程、受限 IPC。
- `renderer/`、`assets/`：播放器/桌宠 UI、媒体资源。
- `lib/`：计划与工具、记忆、OCR、语音等服务。
- `tests/`、`tools/`：自动化测试和构建工具。

## 验收
开发单测、签名 EXE 本机启动、真实文字模型、两步任务、真实合成窗口选取、原生 OCR 与单次授权分析已验证。物理麦克风、人的声音听感、各第三方软件兼容及长期运行稳定性仍需试用。详见 [候选验收清单](docs/2.1-candidate-acceptance.md)。

## License
代码 MIT；媒体素材遵从各自适用的授权。
