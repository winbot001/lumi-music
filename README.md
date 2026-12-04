# Lumi Music

一个 macOS 风格的 Windows 桌面音乐播放器。播放器窗口之外，还常驻一只会跟着音乐跳舞的机器人桌面宠物。

## 功能

- 苹果风格播放器界面，支持聚合侧栏与窄版 iPhone 比例布局
- 播放本地音乐（文件夹 / 文件导入），支持在线搜索与试听
- 黑胶唱片 + 金属唱臂，随音乐节拍实时摆动
- 频谱 / 律动动画，青蓝色音符飘散
- 桌面宠物常驻置顶：
  - 播放时随节拍跳动，激烈段落举手摇摆
  - 鼠标靠近时转头跟随光标（look at）
  - 2 分钟无操作进入睡眠：低头、垂手、眼睛变暗、屏幕滚动绿色代码、头顶飘 ZZZ
- 系统托盘常驻，最小化进托盘
- 顺序播放 / 随机播放 / 单曲循环，播放状态记忆

## 运行

```powershell
npm install
npm start
```

仅预览桌面宠物：

```powershell
npm run pet:preview
```

## 打包

```powershell
npm run build
```

## 结构

```
main.js              Electron 主进程：窗口、托盘、拖拽、媒体探测
preload.js           安全桥接
lib/                 存储、在线搜索、元数据、乱码修复
renderer/            播放器界面与桌面宠物（HTML / CSS / JS）
assets/              图标与示例封面
tests/               单元测试
tools/               构建、图标与调试脚本
```

## 说明

- 用户数据（播放列表、设置）保存在 Electron 的 `userData` 目录，不随项目提交。
- 在线音乐依赖公开接口（iTunes Search / Audius），需要网络访问。

## License

MIT
