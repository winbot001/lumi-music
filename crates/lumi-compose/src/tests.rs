use super::*;
use crate::{rgba, Align};
use windows::{core::w, Win32::UI::WindowsAndMessaging::*};

fn pixel(frame: &[u8], width: usize, x: usize, y: usize) -> [u8; 4] {
    let i = (width * y + x) * 4;
    frame[i..i + 4].try_into().unwrap()
}

#[test]
fn validates_geometry_before_touching_com() {
    assert!(Renderer::headless(0, 4, 1.0).is_err());
    assert!(Renderer::headless(32, 8, f32::NAN).is_err());
    assert!(Renderer::new(HWND::default(), 100, 100, 1.0).is_err());
    assert_eq!(rgba(18, 52, 86, 120), 0x78123456);
}

#[test]
fn transparent_edges_and_dpi_roundtrip() -> Result<()> {
    let mut r = Renderer::headless(65, 48, 2.0)?;
    assert!(r.pixels().is_err());
    r.draw(|c| {
        c.rect(2., 2., 20., 20., 5., rgba(255, 0, 0, 128));
        c.circle(27., 6., 3., rgba(0, 255, 0, 255));
    })?;
    let p = r.pixels()?;
    assert_eq!(p.len(), 65 * 48 * 4);
    assert_eq!(pixel(&p, 65, 4, 4), [0; 4]);
    assert_eq!(pixel(&p, 65, 40, 24), [0, 0, 255, 128]);
    assert_eq!(pixel(&p, 65, 54, 12), [0, 255, 0, 255]);
    assert_eq!(pixel(&p, 65, 64, 47), [0; 4]);

    // Bad resize leaves the previous frame valid, valid resize invalidates it.
    assert!(r.resize(10, 0, 1.0).is_err());
    assert_eq!(r.pixels()?, p);
    r.resize(13, 8, 1.25)?;
    assert!(r.pixels().is_err());
    r.draw(|_| {})?;
    assert!(r.pixels()?.iter().all(|c| *c == 0));
    Ok(())
}

#[test]
fn png_round_trip_center_crop_and_missing_cover() -> Result<()> {
    let path = std::env::temp_dir().join(format!("lumi-wic-{}.png", std::process::id()));
    let mut r = Renderer::headless(60, 20, 1.0)?;
    r.draw(|c| {
        c.rect(0., 0., 60., 20., 0., 0xff00ff00);
        c.rect(20., 0., 20., 20., 0., 0xff0000ff);
    })?;
    r.save_png(&path)?;
    let encoded = std::fs::read(&path).unwrap();
    assert_eq!(&encoded[..8], b"\x89PNG\r\n\x1a\n");
    r.resize(20, 20, 1.0)?;
    r.draw(|c| {
        assert!(!c.image(&path.with_extension("missing"), 0., 0., 20., 20., 0.));
        assert!(c.image(&path, 0., 0., 20., 20., 10.));
    })?;
    std::fs::remove_file(path).unwrap();
    let p = r.pixels()?;
    assert_eq!(pixel(&p, 20, 0, 0), [0; 4]);
    assert_eq!(pixel(&p, 20, 2, 10), [255, 0, 0, 255]);
    assert_eq!(pixel(&p, 20, 17, 10), [255, 0, 0, 255]);
    Ok(())
}

#[test]
fn text_clips_and_layers_clear_every_frame() -> Result<()> {
    let mut r = Renderer::headless(246, 72, 1.5)?;
    r.draw(|c| {
        c.gradient(0., 0., 164., 48., 12., 0xffff0000, 0xff0000ff, false);
        c.stroke(1., 1., 162., 46., 11., 1., 0x77ffffff);
        c.ring(24., 24., 15., 2., 0x77ffffff);
        c.line(42., 12., 42., 36., 1., 0x55ffffff);
    })?;
    let p = r.pixels()?;
    assert!(pixel(&p, 246, 24, 36)[2] > pixel(&p, 246, 222, 36)[2]);
    r.draw(|c| {
        c.text(
            "当前正在播放 • Lorem ipsum",
            12.,
            4.,
            108.,
            40.,
            18.,
            600,
            0xffffffff,
            Align::Left,
        );
    })?;
    let p = r.pixels()?;
    let mut visible = 0;
    for (i, px) in p.chunks_exact(4).enumerate() {
        if px[3] != 0 {
            visible += 1;
            assert!((18..180).contains(&(i % 246)));
        }
    }
    assert!(visible > 100);
    let label = |r: &mut Renderer, s: &str| -> Result<_> {
        r.draw(|c| c.text(s, 0., 0., 164., 48., 16., 500, 0xffffffff, Align::Center))?;
        r.pixels()
    };
    assert_eq!(label(&mut r, "Lumi\n音乐")?, label(&mut r, "Lumi 音乐")?);
    Ok(())
}

struct HiddenWindow(HWND);
impl HiddenWindow {
    fn create() -> Result<Self> {
        // Never set WS_VISIBLE, show, foreground, focus or inject input.
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_NOREDIRECTIONBITMAP | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                w!("STATIC"),
                w!("Lumi composition validation"),
                WS_POPUP,
                -32000,
                -32000,
                512,
                300,
                None,
                None,
                None,
                None,
            )?
        };
        assert!(!unsafe { IsWindowVisible(hwnd) }.as_bool());
        Ok(Self(hwnd))
    }
}
impl Drop for HiddenWindow {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.0);
        }
    }
}

#[test]
#[ignore = "requires an interactive Windows session with DWM"]
fn hidden_window_desktop_composition() -> Result<()> {
    let first = HiddenWindow::create()?;
    let second = HiddenWindow::create()?;
    let mut r = Renderer::new(first.0, 512, 300, 1.0)?;
    let mut other = Renderer::new(second.0, 32, 16, 1.0)?;
    r.draw(|c| c.circle(240., 128., 60., 0xddff6583))?;
    r.fade_to(0.45, 200)?;
    r.fade_to(0.95, 120)?;
    let glass = r.set_glass(Some(18.0));
    eprintln!("Optional host backdrop: {glass:?}");
    r.resize(384, 256, 1.5)?;
    r.draw(|c| {
        c.text(
            "Lumi 音乐",
            5.,
            5.,
            112.,
            40.,
            18.,
            600,
            0xffffffff,
            Align::Center,
        )
    })?;
    r.fade_to(1.0, 0)?;
    r.set_glass(None)?;
    assert!(!unsafe { IsWindowVisible(first.0) }.as_bool());
    drop(r);
    other.draw(|c| c.rect(0., 0., 32., 16., 8., 0x99000000))?;
    Ok(())
}
