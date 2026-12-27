//! Own the Composition tree for one unredirected HWND on its UI thread.
use crate::render::Extent;
use std::cell::RefCell;
use std::rc::{Rc, Weak};
use windows::{
    core::{h, Interface, Result},
    Foundation::{Size, TimeSpan},
    Graphics::DirectX::{DirectXAlphaMode, DirectXPixelFormat},
    System::{DispatcherQueue, DispatcherQueueController},
    Win32::{
        Foundation::{HWND, POINT, SIZE},
        Graphics::{
            Direct2D::{
                Common::D2D_RECT_F, ID2D1Bitmap1, ID2D1Device, ID2D1DeviceContext,
                D2D1_INTERPOLATION_MODE_NEAREST_NEIGHBOR,
            },
            Dwm::{DwmSetWindowAttribute, DWMWA_USE_HOSTBACKDROPBRUSH},
        },
        System::WinRT::{
            Composition::*, CreateDispatcherQueueController, DispatcherQueueOptions,
            DQTAT_COM_NONE, DQTYPE_THREAD_CURRENT,
        },
    },
    UI::Composition::{Desktop::DesktopWindowTarget, *},
};
use windows_numerics::Vector2;

// One queue per thread, including threads already hosted by another application.
// A second window should not lose its queue when the first one closes.
struct UiQueue(Option<DispatcherQueueController>);
thread_local! {
    static QUEUE: RefCell<Weak<UiQueue>> = const { RefCell::new(Weak::new()) };
}

impl UiQueue {
    fn current() -> Result<Rc<Self>> {
        QUEUE.with(|shared| {
            if let Some(existing) = shared.borrow().upgrade() {
                return Ok(existing);
            }
            let controller = if DispatcherQueue::GetForCurrentThread().is_ok() {
                None
            } else {
                // Renderer owns the STA, so the queue must not initialize a second apartment.
                Some(unsafe {
                    CreateDispatcherQueueController(DispatcherQueueOptions {
                        dwSize: size_of::<DispatcherQueueOptions>() as u32,
                        threadType: DQTYPE_THREAD_CURRENT,
                        apartmentType: DQTAT_COM_NONE,
                    })?
                })
            };
            let owner = Rc::new(Self(controller));
            shared.replace(Rc::downgrade(&owner));
            Ok(owner)
        })
    }
}

impl Drop for UiQueue {
    fn drop(&mut self) {
        if let Some(ours) = &self.0 {
            // Completion is dispatched on this thread; never block the UI pump waiting for it.
            let _ = ours.ShutdownQueueAsync();
        }
    }
}

pub(crate) struct Desktop {
    hwnd: HWND,
    target: DesktopWindowTarget,
    root: ContainerVisual,
    backdrop: SpriteVisual,
    front: SpriteVisual,
    surface: ICompositionDrawingSurfaceInterop,
    _graphics: CompositionGraphicsDevice,
    compositor: Compositor,
    glass: Option<f32>,
    _queue: Rc<UiQueue>,
}

impl Desktop {
    pub fn new(hwnd: HWND, device: &ID2D1Device, extent: Extent) -> Result<Self> {
        let queue = UiQueue::current()?;
        let compositor = Compositor::new()?;
        let interop: ICompositorDesktopInterop = compositor.cast()?;
        let target = unsafe { interop.CreateDesktopWindowTarget(hwnd, false)? };
        let root = compositor.CreateContainerVisual()?;
        let backdrop = compositor.CreateSpriteVisual()?;
        backdrop.SetIsVisible(false)?;
        let front = compositor.CreateSpriteVisual()?;
        let graphics = unsafe {
            compositor
                .cast::<ICompositorInterop>()?
                .CreateGraphicsDevice(device)?
        };
        let drawing = graphics.CreateDrawingSurface(
            Size {
                Width: extent.width as f32,
                Height: extent.height as f32,
            },
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            DirectXAlphaMode::Premultiplied,
        )?;
        front.SetBrush(&compositor.CreateSurfaceBrushWithSurface(&drawing)?)?;
        root.Children()?.InsertAtBottom(&backdrop)?;
        root.Children()?.InsertAtTop(&front)?;
        let result = Self {
            hwnd,
            target,
            root,
            backdrop,
            front,
            surface: drawing.cast()?,
            _graphics: graphics,
            compositor,
            glass: None,
            _queue: queue,
        };
        result.set_size(extent)?;
        result.target.SetRoot(&result.root)?;
        Ok(result)
    }

    fn set_size(&self, extent: Extent) -> Result<()> {
        let size = Vector2 {
            X: extent.width as f32,
            Y: extent.height as f32,
        };
        self.root.SetSize(size)?;
        self.front.SetSize(size)?;
        self.backdrop.SetSize(size)?;
        if let Some(radius) = self.glass {
            self.clip_backdrop(size, radius * extent.scale)?;
        }
        Ok(())
    }

    pub fn resize(&self, extent: Extent) -> Result<()> {
        unsafe {
            self.surface.Resize(SIZE {
                cx: extent.width as i32,
                cy: extent.height as i32,
            })?
        };
        self.set_size(extent)
    }

    fn clip_backdrop(&self, size: Vector2, radius: f32) -> Result<()> {
        let radius = radius.clamp(0.0, size.X.min(size.Y) * 0.5);
        let shape = self.compositor.CreateRoundedRectangleGeometry()?;
        shape.SetSize(size)?;
        shape.SetCornerRadius(Vector2 {
            X: radius,
            Y: radius,
        })?;
        self.backdrop
            .SetClip(&self.compositor.CreateGeometricClipWithGeometry(&shape)?)
    }

    fn enable_backdrop(&self, enabled: bool) -> Result<()> {
        let flag = i32::from(enabled);
        unsafe {
            DwmSetWindowAttribute(
                self.hwnd,
                DWMWA_USE_HOSTBACKDROPBRUSH,
                (&flag as *const i32).cast(),
                size_of::<i32>() as u32,
            )
        }
    }

    pub fn glass(&mut self, radius: Option<f32>, scale: f32) -> Result<()> {
        if let Some(value) = radius {
            self.clip_backdrop(self.front.Size()?, value * scale)?;
            self.backdrop
                .SetBrush(&self.compositor.CreateHostBackdropBrush()?)?;
            self.enable_backdrop(true)?;
            if let Err(err) = self.backdrop.SetIsVisible(true) {
                let _ = self.enable_backdrop(false);
                return Err(err);
            }
        } else if self.glass.is_some() {
            self.backdrop.SetIsVisible(false)?;
            self.enable_backdrop(false)?;
        }
        self.glass = radius;
        Ok(())
    }

    pub fn fade(&self, opacity: f32, ms: u32) -> Result<()> {
        let opacity = opacity.clamp(0.0, 1.0);
        if ms == 0 {
            self.root.StopAnimation(h!("Opacity"))?;
            return self.root.SetOpacity(opacity);
        }
        // Use Composition's current opacity as the implicit start on every retarget.
        let curve = self.compositor.CreateCubicBezierEasingFunction(
            Vector2 { X: 0.18, Y: 0.8 },
            Vector2 { X: 0.26, Y: 1.0 },
        )?;
        let animation = self.compositor.CreateScalarKeyFrameAnimation()?;
        animation.SetDuration(TimeSpan {
            Duration: i64::from(ms) * 10_000,
        })?;
        animation.InsertKeyFrameWithEasingFunction(1.0, opacity, &curve)?;
        self.root.StartAnimation(h!("Opacity"), &animation)
    }

    pub fn present(&self, frame: &ID2D1Bitmap1, extent: Extent) -> Result<()> {
        let mut offset = POINT::default();
        unsafe {
            let dc: ID2D1DeviceContext = self.surface.BeginDraw(None, &mut offset)?;
            // Composition may place our surface inside a larger texture atlas.
            // Keep destination units in pixels even when the source uses a custom DPI.
            dc.SetDpi(96.0, 96.0);
            let dest = D2D_RECT_F {
                left: offset.x as f32,
                top: offset.y as f32,
                right: offset.x as f32 + extent.width as f32,
                bottom: offset.y as f32 + extent.height as f32,
            };
            dc.Clear(None);
            dc.DrawBitmap(
                frame,
                Some(&dest),
                1.0,
                D2D1_INTERPOLATION_MODE_NEAREST_NEIGHBOR,
                None,
                None,
            );
            self.surface.EndDraw()
        }
    }
}

impl Drop for Desktop {
    fn drop(&mut self) {
        if self.glass.is_some() {
            let _ = self.enable_backdrop(false);
        }
        let _ = self.target.Close();
    }
}
