//! Drawing in logical DIPs with straight-alpha 0xAARRGGBB colors.
#![allow(clippy::too_many_arguments)]

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};
use windows::{
    core::{w, Result, HSTRING},
    Win32::{
        Foundation::{E_INVALIDARG, GENERIC_READ},
        Graphics::{
            Direct2D::{Common::*, *},
            DirectWrite::*,
            Imaging::*,
        },
        System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
    },
};
use windows_numerics::{Matrix3x2, Vector2};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Align {
    Left,
    Center,
    Right,
}

pub const fn rgba(r: u8, g: u8, b: u8, a: u8) -> u32 {
    u32::from_be_bytes([a, r, g, b])
}

fn color(value: u32) -> D2D1_COLOR_F {
    let [a, r, g, b] = value.to_be_bytes();
    D2D1_COLOR_F {
        r: r as f32 / 255.,
        g: g as f32 / 255.,
        b: b as f32 / 255.,
        a: a as f32 / 255.,
    }
}

fn point(x: f32, y: f32) -> Vector2 {
    Vector2 { X: x, Y: y }
}
fn bounds(x: f32, y: f32, w: f32, h: f32) -> D2D_RECT_F {
    D2D_RECT_F {
        left: x,
        top: y,
        right: x + w,
        bottom: y + h,
    }
}
fn rounded(x: f32, y: f32, w: f32, h: f32, radius: f32) -> D2D1_ROUNDED_RECT {
    let r = radius.max(0.0).min(0.5 * w.min(h));
    D2D1_ROUNDED_RECT {
        rect: bounds(x, y, w, h),
        radiusX: r,
        radiusY: r,
    }
}
fn ellipse(x: f32, y: f32, r: f32) -> D2D1_ELLIPSE {
    D2D1_ELLIPSE {
        point: point(x, y),
        radiusX: r,
        radiusY: r,
    }
}

pub(crate) struct Resources {
    pub wic: IWICImagingFactory,
    solid: ID2D1SolidColorBrush,
    write: IDWriteFactory,
    formats: HashMap<(u32, u16, Align), IDWriteTextFormat>,
    cover: Option<(PathBuf, ID2D1BitmapBrush, D2D_SIZE_F)>,
}

impl Resources {
    pub fn new(dc: &ID2D1DeviceContext) -> Result<Self> {
        unsafe {
            Ok(Self {
                wic: CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?,
                solid: dc.CreateSolidColorBrush(&color(0), None)?,
                write: DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?,
                formats: HashMap::new(),
                cover: None,
            })
        }
    }

    fn format(&mut self, size: f32, weight: u16, align: Align) -> Result<IDWriteTextFormat> {
        let key = (size.to_bits(), weight, align);
        if let Some(format) = self.formats.get(&key) {
            return Ok(format.clone());
        }
        let format = unsafe {
            let format = self.write.CreateTextFormat(
                w!("Microsoft YaHei UI"),
                None,
                DWRITE_FONT_WEIGHT(i32::from(weight)),
                DWRITE_FONT_STYLE_NORMAL,
                DWRITE_FONT_STRETCH_NORMAL,
                size,
                w!("zh-CN"),
            )?;
            format.SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP)?;
            format.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER)?;
            format.SetTextAlignment(match align {
                Align::Left => DWRITE_TEXT_ALIGNMENT_LEADING,
                Align::Center => DWRITE_TEXT_ALIGNMENT_CENTER,
                Align::Right => DWRITE_TEXT_ALIGNMENT_TRAILING,
            })?;
            let mark = self.write.CreateEllipsisTrimmingSign(&format)?;
            let trim = DWRITE_TRIMMING {
                granularity: DWRITE_TRIMMING_GRANULARITY_CHARACTER,
                ..Default::default()
            };
            format.SetTrimming(&trim, &mark)?;
            format
        };
        // Animating sizes should not create an unbounded collection of formats.
        if self.formats.len() >= 128 {
            self.formats.clear();
        }
        self.formats.insert(key, format.clone());
        Ok(format)
    }

    fn cover(
        &mut self,
        rt: &ID2D1RenderTarget,
        path: &Path,
    ) -> Result<(ID2D1BitmapBrush, D2D_SIZE_F)> {
        if let Some((cached, brush, size)) = &self.cover {
            if cached == path {
                return Ok((brush.clone(), *size));
            }
        }
        let file = HSTRING::from(path.as_os_str());
        unsafe {
            let decoder = self.wic.CreateDecoderFromFilename(
                &file,
                None,
                GENERIC_READ,
                WICDecodeMetadataCacheOnDemand,
            )?;
            let frame = decoder.GetFrame(0)?;
            let (mut w, mut h) = (0, 0);
            frame.GetSize(&mut w, &mut h)?;
            if w == 0 || h == 0 || w.max(h) > 16384 || u64::from(w) * u64::from(h) > 64_000_000 {
                return Err(E_INVALIDARG.into());
            }
            let convert = self.wic.CreateFormatConverter()?;
            convert.Initialize(
                &frame,
                &GUID_WICPixelFormat32bppPBGRA,
                WICBitmapDitherTypeNone,
                None,
                0.0,
                WICBitmapPaletteTypeCustom,
            )?;
            // D2D may retain its WIC source for the lifetime of the brush. Decode
            // eagerly into a separate bitmap so track changes never lock a cover.
            let decoded = if w.max(h) > 1536 {
                let scale = 1536.0 / w.max(h) as f32;
                let small = self.wic.CreateBitmapScaler()?;
                small.Initialize(
                    &convert,
                    ((w as f32 * scale) as u32).max(1),
                    ((h as f32 * scale) as u32).max(1),
                    WICBitmapInterpolationModeFant,
                )?;
                self.wic
                    .CreateBitmapFromSource(&small, WICBitmapCacheOnLoad)?
            } else {
                self.wic
                    .CreateBitmapFromSource(&convert, WICBitmapCacheOnLoad)?
            };
            let bitmap = rt.CreateBitmapFromWicBitmap(&decoded, None)?;
            let size = bitmap.GetSize();
            let brush = rt.CreateBitmapBrush(&bitmap, None, None)?;
            self.cover = Some((path.to_owned(), brush.clone(), size));
            Ok((brush, size))
        }
    }
}

pub struct Canvas<'a> {
    rt: &'a ID2D1RenderTarget,
    resources: &'a mut Resources,
    pub(crate) status: Result<()>,
}

impl<'a> Canvas<'a> {
    pub(crate) fn new(rt: &'a ID2D1RenderTarget, resources: &'a mut Resources) -> Self {
        Self {
            rt,
            resources,
            status: Ok(()),
        }
    }

    fn brush(&self, value: u32) -> &ID2D1SolidColorBrush {
        unsafe {
            self.resources.solid.SetColor(&color(value));
        }
        &self.resources.solid
    }

    pub fn rect(&mut self, x: f32, y: f32, w: f32, h: f32, radius: f32, fill: u32) {
        if w <= 0.0 || h <= 0.0 {
            return;
        }
        unsafe {
            self.rt
                .FillRoundedRectangle(&rounded(x, y, w, h, radius), self.brush(fill));
        }
    }

    pub fn stroke(&mut self, x: f32, y: f32, w: f32, h: f32, radius: f32, width: f32, fill: u32) {
        if w <= 0.0 || h <= 0.0 || width <= 0.0 {
            return;
        }
        unsafe {
            self.rt.DrawRoundedRectangle(
                &rounded(x, y, w, h, radius),
                self.brush(fill),
                width,
                None,
            );
        }
    }

    pub fn gradient(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        radius: f32,
        from: u32,
        to: u32,
        vertical: bool,
    ) {
        if w <= 0.0 || h <= 0.0 || self.status.is_err() {
            return;
        }
        let stops = [
            D2D1_GRADIENT_STOP {
                position: 0.0,
                color: color(from),
            },
            D2D1_GRADIENT_STOP {
                position: 1.0,
                color: color(to),
            },
        ];
        let line = D2D1_LINEAR_GRADIENT_BRUSH_PROPERTIES {
            startPoint: point(x, y),
            endPoint: if vertical {
                point(x, y + h)
            } else {
                point(x + w, y)
            },
        };
        unsafe {
            self.status = self
                .rt
                .CreateGradientStopCollection(&stops, D2D1_GAMMA_2_2, D2D1_EXTEND_MODE_CLAMP)
                .and_then(|stops| self.rt.CreateLinearGradientBrush(&line, None, &stops))
                .map(|brush| {
                    self.rt
                        .FillRoundedRectangle(&rounded(x, y, w, h, radius), &brush)
                });
        }
    }

    pub fn line(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, width: f32, fill: u32) {
        if width <= 0.0 {
            return;
        }
        unsafe {
            self.rt
                .DrawLine(point(x1, y1), point(x2, y2), self.brush(fill), width, None);
        }
    }

    pub fn circle(&mut self, cx: f32, cy: f32, r: f32, fill: u32) {
        if r <= 0.0 {
            return;
        }
        unsafe {
            self.rt.FillEllipse(&ellipse(cx, cy, r), self.brush(fill));
        }
    }

    pub fn ring(&mut self, cx: f32, cy: f32, r: f32, width: f32, fill: u32) {
        if r <= 0.0 || width <= 0.0 {
            return;
        }
        unsafe {
            self.rt
                .DrawEllipse(&ellipse(cx, cy, r), self.brush(fill), width, None);
        }
    }

    pub fn text(
        &mut self,
        text: &str,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        size: f32,
        weight: u16,
        fill: u32,
        align: Align,
    ) {
        if text.is_empty() || w <= 0.0 || h <= 0.0 || size <= 0.0 || self.status.is_err() {
            return;
        }
        let format = match self.resources.format(size, weight, align) {
            Ok(format) => format,
            Err(e) => {
                self.status = Err(e);
                return;
            }
        };
        // No-wrap disables automatic line breaks, but DirectWrite still honors
        // explicit ones in metadata and transcripts. Keep this a single row.
        let units: Vec<u16> = text
            .encode_utf16()
            .map(|u| match u {
                0x000a..=0x000d | 0x0085 | 0x2028 | 0x2029 => 0x20,
                _ => u,
            })
            .collect();
        unsafe {
            self.rt.DrawText(
                &units,
                &format,
                &bounds(x, y, w, h),
                self.brush(fill),
                D2D1_DRAW_TEXT_OPTIONS_CLIP | D2D1_DRAW_TEXT_OPTIONS_ENABLE_COLOR_FONT,
                DWRITE_MEASURING_MODE_NATURAL,
            );
        }
    }

    /// Center-crop a local WIC-supported image. Drawing can continue after a failed decode.
    pub fn image(&mut self, path: &Path, x: f32, y: f32, w: f32, h: f32, radius: f32) -> bool {
        if w <= 0.0 || h <= 0.0 {
            return false;
        }
        let Ok((brush, size)) = self.resources.cover(self.rt, path) else {
            return false;
        };
        let s = (w / size.width).max(h / size.height);
        let transform = Matrix3x2 {
            M11: s,
            M22: s,
            M31: x + (w - size.width * s) * 0.5,
            M32: y + (h - size.height * s) * 0.5,
            ..Default::default()
        };
        unsafe {
            brush.SetTransform(&transform);
            self.rt
                .FillRoundedRectangle(&rounded(x, y, w, h, radius), &brush);
        }
        true
    }
}
