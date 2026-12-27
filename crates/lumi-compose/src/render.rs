use std::{marker::PhantomData, path::Path, rc::Rc};
use windows::{
    core::{Error, Interface, Result, HSTRING},
    Win32::{
        Foundation::{E_FAIL, E_INVALIDARG, GENERIC_WRITE, HMODULE, HWND},
        Graphics::{
            Direct2D::{Common::*, *},
            Direct3D::{D3D_DRIVER_TYPE, D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP},
            Direct3D11::*,
            Dxgi::{Common::DXGI_FORMAT_B8G8R8A8_UNORM, IDXGIDevice},
            Imaging::*,
        },
        System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_SINGLETHREADED},
    },
};

use crate::{
    canvas::{Canvas, Resources},
    desktop::Desktop,
};

#[cfg(test)]
#[path = "tests.rs"]
mod tests;

struct Apartment(PhantomData<Rc<()>>);
impl Apartment {
    fn enter() -> Result<Self> {
        unsafe {
            RoInitialize(RO_INIT_SINGLETHREADED)?;
        }
        Ok(Self(PhantomData))
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { RoUninitialize() }
    }
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) struct Extent {
    pub width: u32,
    pub height: u32,
    pub scale: f32,
}

impl Extent {
    fn new(width: u32, height: u32, scale: f32) -> Result<Self> {
        if !(1..=16384).contains(&width)
            || !(1..=16384).contains(&height)
            || !(0.25..=10.0).contains(&scale)
        {
            return Err(E_INVALIDARG.into());
        }
        Ok(Self {
            width,
            height,
            scale,
        })
    }

    fn bitmap(self, dc: &ID2D1DeviceContext, options: D2D1_BITMAP_OPTIONS) -> Result<ID2D1Bitmap1> {
        let props = D2D1_BITMAP_PROPERTIES1 {
            pixelFormat: D2D1_PIXEL_FORMAT {
                format: DXGI_FORMAT_B8G8R8A8_UNORM,
                alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED,
            },
            dpiX: 96.0,
            dpiY: 96.0,
            bitmapOptions: options,
            ..Default::default()
        };
        unsafe {
            dc.CreateBitmap(
                D2D_SIZE_U {
                    width: self.width,
                    height: self.height,
                },
                None,
                0,
                &props,
            )
        }
    }
}

fn graphics(driver: D3D_DRIVER_TYPE) -> Result<ID2D1Device> {
    let mut gpu = None;
    unsafe {
        D3D11CreateDevice(
            None,
            driver,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut gpu),
            None,
            None,
        )?;
        let dxgi: IDXGIDevice = gpu.ok_or(E_FAIL)?.cast()?;
        let factory: ID2D1Factory1 = D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
        factory.CreateDevice(&dxgi)
    }
}

/// STA-bound renderer. Retain on the thread that owns the window and its message loop.
/// Dimensions are physical pixels. The scale converts drawing units (DIPs) to pixels.
pub struct Renderer {
    desktop: Option<Desktop>,
    frame: ID2D1Bitmap1,
    dc: ID2D1DeviceContext,
    resources: Resources,
    extent: Extent,
    painted: bool,
    // Drop all COM objects before leaving the apartment.
    _apartment: Apartment,
}

impl Renderer {
    /// Attach to a WS_EX_NOREDIRECTIONBITMAP window without activating it.
    pub fn new(hwnd: HWND, width: u32, height: u32, scale: f32) -> Result<Self> {
        let extent = Extent::new(width, height, scale)?;
        if hwnd.0.is_null() {
            return Err(E_INVALIDARG.into());
        }
        Self::init(Some(hwnd), extent)
    }

    /// Deterministic software rendering without creating any window, dispatcher or compositor.
    pub fn headless(width: u32, height: u32, scale: f32) -> Result<Self> {
        Self::init(None, Extent::new(width, height, scale)?)
    }

    fn init(hwnd: Option<HWND>, extent: Extent) -> Result<Self> {
        let apartment = Apartment::enter()?;
        let device = if hwnd.is_some() {
            graphics(D3D_DRIVER_TYPE_HARDWARE).or_else(|_| graphics(D3D_DRIVER_TYPE_WARP))?
        } else {
            graphics(D3D_DRIVER_TYPE_WARP)?
        };
        let dc = unsafe { device.CreateDeviceContext(D2D1_DEVICE_CONTEXT_OPTIONS_NONE)? };
        let frame = extent.bitmap(&dc, D2D1_BITMAP_OPTIONS_TARGET)?;
        let resources = Resources::new(&dc)?;
        let desktop = hwnd.map(|h| Desktop::new(h, &device, extent)).transpose()?;
        Ok(Self {
            desktop,
            frame,
            dc,
            resources,
            extent,
            painted: false,
            _apartment: apartment,
        })
    }

    /// Skip minimized (zero-sized) WM_SIZE messages at the call site.
    pub fn resize(&mut self, width: u32, height: u32, scale: f32) -> Result<()> {
        let next = Extent::new(width, height, scale)?;
        if next == self.extent {
            return Ok(());
        }
        let frame = next.bitmap(&self.dc, D2D1_BITMAP_OPTIONS_TARGET)?;
        if let Some(desktop) = &self.desktop {
            desktop.resize(next)?;
        }
        self.frame = frame;
        self.extent = next;
        self.painted = false;
        Ok(())
    }

    /// Optional host backdrop. Unavailable on some systems; drawing still works on failure.
    pub fn set_glass(&mut self, radius: Option<f32>) -> Result<()> {
        if radius.is_some_and(|r| !r.is_finite() || r < 0.0) {
            return Err(E_INVALIDARG.into());
        }
        if let Some(desktop) = &mut self.desktop {
            desktop.glass(radius, self.extent.scale)?;
        }
        Ok(())
    }

    /// Retarget the complete visual tree, or set opacity immediately with a zero duration.
    pub fn fade_to(&self, opacity: f32, duration_ms: u32) -> Result<()> {
        if !opacity.is_finite() {
            return Err(E_INVALIDARG.into());
        }
        if let Some(desktop) = &self.desktop {
            if duration_ms == 0 {
                desktop.fade(opacity, 0)?;
            } else {
                // A rejected animation must not leave the overlay stuck at the
                // initial invisible opacity used while showing its HWND.
                desktop
                    .fade(opacity, duration_ms)
                    .or_else(|_| desktop.fade(opacity, 0))?;
            }
        }
        Ok(())
    }

    /// Clear to transparent, paint a complete frame and present it to the HWND if attached.
    pub fn draw(&mut self, paint: impl FnOnce(&mut Canvas<'_>)) -> Result<()> {
        self.painted = false;
        let dpi = self.extent.scale * 96.0;
        unsafe {
            self.dc.SetTarget(&self.frame);
            self.dc.SetDpi(dpi, dpi);
            self.dc
                .SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
            self.dc.BeginDraw();
            self.dc.Clear(None);
        }
        let mut canvas = Canvas::new(&self.dc, &mut self.resources);
        paint(&mut canvas);
        let finished = unsafe {
            let status = self.dc.EndDraw(None, None);
            // Release the output binding before another context samples this texture.
            self.dc.SetTarget(None::<&ID2D1Image>);
            status
        };
        finished?;
        canvas.status?;
        self.painted = true;
        if let Some(desktop) = &self.desktop {
            desktop.present(&self.frame, self.extent)?;
        }
        Ok(())
    }

    fn pixels(&self) -> Result<Vec<u8>> {
        if !self.painted {
            return Err(Error::new(E_FAIL, "No completed frame"));
        }
        let staging = self.extent.bitmap(
            &self.dc,
            D2D1_BITMAP_OPTIONS_CPU_READ | D2D1_BITMAP_OPTIONS_CANNOT_DRAW,
        )?;
        let row = self.extent.width as usize * 4;
        let mut pixels = Vec::with_capacity(row * self.extent.height as usize);
        unsafe {
            staging.CopyFromBitmap(None, &self.frame, None)?;
            let mapped = staging.Map(D2D1_MAP_OPTIONS_READ)?;
            // Copy only the used bytes of each row; D3D's pitch can include padding.
            for y in 0..self.extent.height as usize {
                let data = mapped.bits.add(y * mapped.pitch as usize);
                pixels.extend_from_slice(std::slice::from_raw_parts(data, row));
            }
            staging.Unmap()?;
        }
        // D2D draws premultiplied pixels whereas PNG stores straight alpha.
        for pixel in pixels.chunks_exact_mut(4) {
            let a = u32::from(pixel[3]);
            if (1..255).contains(&a) {
                for c in &mut pixel[..3] {
                    *c = ((u32::from(*c) * 255 + a / 2) / a).min(255) as u8;
                }
            }
        }
        Ok(pixels)
    }

    /// Save only our own last drawing, never screen contents or the desktop backdrop.
    pub fn save_png(&self, path: impl AsRef<Path>) -> Result<()> {
        let pixels = self.pixels()?;
        let wic = &self.resources.wic;
        let file = HSTRING::from(path.as_ref().as_os_str());
        unsafe {
            let stream = wic.CreateStream()?;
            stream.InitializeFromFilename(&file, GENERIC_WRITE.0)?;
            let encoder = wic.CreateEncoder(&GUID_ContainerFormatPng, std::ptr::null())?;
            encoder.Initialize(&stream, WICBitmapEncoderNoCache)?;
            let (mut frame, mut options) = (None, None);
            encoder.CreateNewFrame(&mut frame, &mut options)?;
            let frame = frame.ok_or(E_FAIL)?;
            frame.Initialize(options.as_ref())?;
            frame.SetSize(self.extent.width, self.extent.height)?;
            let dpi = f64::from(self.extent.scale) * 96.0;
            frame.SetResolution(dpi, dpi)?;
            let mut format = GUID_WICPixelFormat32bppBGRA;
            frame.SetPixelFormat(&mut format)?;
            if format != GUID_WICPixelFormat32bppBGRA {
                return Err(E_FAIL.into());
            }
            frame.WritePixels(self.extent.height, self.extent.width * 4, &pixels)?;
            frame.Commit()?;
            encoder.Commit()
        }
    }
}
