# Lumi 2.1 动效素材

[离线预览](../preview/motion.html) 可以交互比较八个模块。[开发文档](../docs/2.1-motion.md) 记录接线、验收和打包。

## 源文件

| 目录 | 可编辑内容 | 运行时对应文件 |
| --- | --- | --- |
| [assistant](assistant/) | 待机、聆听、思考、搜索、识别、执行、完成、失败共 8 个图标 | renderer/motion-agent.js、motion-agent.css、motion-curves.css |
| [brand](brand/) | 机器人开机标志，分离外环、耳机、面罩、眼睛、天线和星光 | renderer/motion-agent.js |
| [player](player/) | 播放和暂停的两片路径、红心星光、封面与黑胶轨迹 | renderer/motion-player.js |
| [pet](pet/) | 16 个表情对位图，跳舞、练功、舞剑、御剑飞行的独立装饰层 | renderer/pet.html、pet-motion-fx.css |
| [focus](focus/) | 计时盘、完成花瓣和歌词换行微光 | renderer/motion-focus-lyrics.js |
| [friction](friction/) | [原生工程](friction/Lumi-Motion.friction)、3 个表达式预设和 [3 个动画 SVG](friction/exports/) | tools/motion-art.cjs 生成同曲线的 CSS |

打开 [Lumi-Motion.friction](friction/Lumi-Motion.friction) 即可编辑 17 个场景、235 个图元。思考、搜索、识别有 5 条动画轨道、188 个关键帧，另有 14 个静态矢量场景。桌宠、播放、歌词等事件仍由 Lumi 的运行状态控制。已用 Friction 1.0.0 实际导入、保存、读回、导出和打开工程。

单独查看三段动画可打开 [思考](friction/exports/thinking.svg)、[搜索](friction/exports/searching.svg) 和 [识别](friction/exports/scanning.svg)。编辑工程后请将需要的图元或参数同步到渲染代码。原生工程不随客户端自动执行。

## Friction 编辑参考

以图标的 24 × 24 设计坐标为基准。SVG 文件使用较大的外部显示尺寸，若导入后按 240 × 240 像素工作，平移幅度也需要乘以 10。工程按 30 fps 保存。三份预设已用 Friction 1.0 的表达式解析器和动画属性实际执行，编辑器验证采用隔离配置。

| 预设 | 目标属性 | 设置 |
| --- | --- | --- |
| [lumi-orbit.fexpr](friction/lumi-orbit.fexpr) | searching.svg 扫描扇形的旋转角度 | 以画布中心 (12, 12) 为轴，每 1.8 秒一圈。仅旋转扇形，保留静态雷达底环。 |
| [lumi-bob.fexpr](friction/lumi-bob.fexpr) | thinking.svg 三个圆点的 Y 坐标 | 0.9 秒循环，幅度 3.8 设计单位。复制三份，依次错开约 0.22 秒。 |
| [lumi-read.fexpr](friction/lumi-read.fexpr) | scanning.svg 中间扫描线的 Y 坐标 | 1.6 秒往返，基线 12，上下各 6 单位，取景框固定。 |

若编辑器未显示导入预设，可查看每份文件中 bindings 和 script 两个字段，用作属性表达式的绑定与计算内容。修改图形后应把最终路径同步回对应的渲染文件。原始可编辑稿与应用运行资源分开保存，应用不会从磁盘读取并执行表达式。

## 重新生成

在工程根目录执行 `npm run motion:art` 会从程序中的几何与曲线重新生成 assistant、brand、friction、renderer/motion-curves.css 和 preview/motion-pet.html。先将外部编辑器里的手改稿另存，避免被覆盖。播放器、专注与桌宠图稿另有对应测试。
