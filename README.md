# Lumi Music 2.1.0 Motion

Windows 音乐空间、曲库工作台与 AI 桌面伴侣。新增 8 组动效和 Friction 可编辑工程，保留黑胶环形频谱。

[下载 Windows x64 版](https://github.com/winbot001/lumi-music/releases/tag/v2.1.0) · [开发日志与踩坑记录](docs/2.1-motion.md) · [Friction 工程说明](art/friction/README.md)

完整解压后运行 `Lumi Music Motion\Lumi Music.exe`。宿主沿用项目自签名，Windows 可能显示发布者或信誉提示。源码包中的 `preview/motion.html` 可在浏览器中离线体验动效。

![动效预览](docs/motion-showcase.png)

## 功能
- **大脑**：本地精确命令、文字模型对话、多会话、多步计划、预览确认、取消和真实执行回执。
- **手和眼睛**：播放器、授权文本目录、公开网页、选择窗口一次性观察、特定 UI Automation 控件、本地中英文 OCR；只有明确批准的选定文字发送给配置模型。
- **记忆**：本地事实与偏好、检索、更正删除、可选加密聊天历史。
- **主动性**：提醒、定时检查、条件监控、任务中心、暂停和免打扰。应用关闭期间不会继续检查。
- **声音与身体**：独立语音服务、Windows 中文离线识别、朗读停止、动作表情及状态联动。录音和自动朗读默认关闭。
- 三种界面共用播放器状态、四种玻璃材质；使用合法授权的音乐来源。

## Windows x64 运行
本版采用 Electron 45.8.2。开发时请安装 Node.js 与 npm，在本目录运行以下命令。

```powershell
npm install
npm test
npm start
```

发行版使用独立用户数据目录，不自动导入旧配置、曲库、记忆或密钥。模型和独立语音配置在应用设置中填写。无模型配置也可使用本地能力。

## 打包
构建脚本验证官方运行时与签名。构建者需配置个人签名证书、已校验的运行时目录与 ZIP。
```powershell
powershell -NoProfile -File tools/build.ps1 -RuntimeTarget electron45 -ElectronDist "<verified dist>" -ElectronArchive "<verified official electron-v45.8.2-win32-x64.zip>"
```
也可将 `LUMI_MOTION_RUNTIME` 指向本版完整解压的程序目录，执行 `npm run motion:build` 复用经哈希校验的运行时。工程的 `dist` 目录只存放构建产物。

## 项目结构
- `main.js`、`preload.js`：Electron 主进程、受限 IPC。
- `renderer/`、`assets/`：播放器/桌宠 UI、媒体资源。
- `lib/`：计划与工具、记忆、OCR、语音等服务。
- `tests/`、`tools/`：自动化测试和构建工具。

## 验收
本版通过 656 项单测、51 项 Electron 隔离检查及 Windows 解压包启动和交互检查。详见 [复测方法与边界](docs/2.1-motion.md)。此前的 [候选验收清单](docs/2.1-candidate-acceptance.md) 保留供查阅。

## License
代码 MIT；媒体素材遵从各自适用的授权。


### 试用修复：音频失败与桌宠拖动
- 不支持或损坏的音频默认跳过；全队列无可播放音源时停止，不自动重试权限拦截或主动取消。
- 桌宠拖动采用独立 16ms 更新，跳过重复位移并固定名义尺寸，松手保存最终位置。
- 实际 Electron 45 使用合成损坏文件、静音样本及测试窗口完成回归；未测试用户音频。
