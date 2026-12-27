# lumi-compose

Lumi Music 的 Windows 原生绘制库。源码可选 MIT 或 Apache-2.0 许可。

## 使用

在拥有 HWND 的线程创建 `Renderer::new(hwnd, width_px, height_px, dpi / 96.0)`。窗口需要 `WS_EX_NOREDIRECTIONBITMAP`，窗口的消息循环、显示和输入由调用方控制。库在当前线程初始化 WinRT STA，使用已有的 DispatcherQueue，或在没有队列时创建一份。同一线程上的多个窗口可共享队列。请在销毁 HWND 前释放 Renderer。

每次 `draw` 从透明背景开始。Canvas 使用 DIP 逻辑坐标和 `0xAARRGGBB` 颜色。文字单行居中并按宽度截断。封面按短边填满目标区域、居中裁切，可用圆角。重复绘制同一路径会复用上一张封面，切换图片时请使用不同路径。解码失败会返回 false，调用方可继续画占位图。

`set_glass(Some(radius))` 请求 DWM 主机背景画刷。操作系统不支持时调用会返回错误，基础绘制仍可使用。画刷效果依赖系统设置及前景的透明度。`fade_to` 支持重定向正在运行的透明度动画，持续时间为零时立即应用。

## 离屏验证

```rust,no_run
use lumi_compose::{Align, Renderer};

let mut scene = Renderer::headless(640, 128, 2.0)?;
scene.draw(|c| {
    c.rect(0., 0., 320., 64., 32., 0xf4202234);
    c.text("Lumi Music", 24., 8., 272., 48., 20., 600, 0xffffffff, Align::Center);
})?;
scene.save_png("preview.png")?;
# Ok::<(), windows::core::Error>(())
```

离屏模式使用 WARP。PNG 只保存应用自身的最后一帧，不采集桌面，也不含 DWM 背景和合成器的全局透明度动画。尺寸或 DPI 改变后需先重绘。

在有 Windows 桌面会话的机器上，可从工作区根目录运行 `cargo test -p lumi-compose -- --include-ignored --nocapture`。该命令包含双隐藏窗口测试，窗口未设置可见标志，测试不注入输入。没有桌面会话时可运行 `cargo test -p lumi-compose` 仅验证离屏流程。
