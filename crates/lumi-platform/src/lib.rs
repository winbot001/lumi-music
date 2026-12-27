//! Small Win32 host. All window operations stay on the creating thread.
//! The window procedure never borrows application state, even on nested dispatch.
use std::mem::size_of;
use windows::{
    core::{w, Error, Result},
    Win32::{
        Foundation::*,
        Graphics::Gdi::*,
        System::LibraryLoader::GetModuleHandleW,
        UI::{HiDpi::*, Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
    },
};
const WAKE: u32 = WM_APP + 1;
const CANCEL: u32 = WM_APP + 2;
const RESCALE: u32 = WM_APP + 3;
const CLOSE: u32 = WM_APP + 4;
const LEFT: u32 = 0x02A3;

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    let queued = match msg {
        WM_MOUSEACTIVATE => return LRESULT(MA_NOACTIVATE as isize),
        WM_CLOSE => CLOSE,
        WM_CAPTURECHANGED | WM_CANCELMODE | WM_KILLFOCUS => CANCEL,
        WM_DPICHANGED | WM_DISPLAYCHANGE | WM_SETTINGCHANGE => RESCALE,
        WM_ERASEBKGND => return LRESULT(1),
        _ => return DefWindowProcW(hwnd, msg, w, l),
    };
    let _ = PostMessageW(Some(hwnd), queued, w, LPARAM(0));
    LRESULT(0)
}

fn work_at(pt: POINT) -> Result<RECT> {
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        GetMonitorInfoW(MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST), &mut info).ok()?;
    }
    Ok(info.rcWork)
}

pub fn animations() -> bool {
    let mut enabled = 1i32;
    unsafe {
        let _ = SystemParametersInfoW(
            SPI_GETCLIENTAREAANIMATION,
            0,
            Some(std::ptr::addr_of_mut!(enabled).cast()),
            Default::default(),
        );
    }
    enabled != 0
}

#[derive(Clone, Copy, Debug)]
pub enum Event {
    Mail,
    Tick,
    Resize,
    Move(f32, f32),
    Down(f32, f32),
    Up(f32, f32),
    Leave,
    Cancel,
    Close,
}

/// Cross-thread notification handle. Carries no pointers to application memory.
#[derive(Copy, Clone)]
pub struct Waker(isize);
impl Waker {
    pub fn wake(self) -> bool {
        unsafe { PostMessageW(Some(HWND(self.0 as _)), WAKE, WPARAM(0), LPARAM(0)).is_ok() }
    }
}
pub struct Window {
    hwnd: HWND,
    scale: f32,
    size: (i32, i32),
    logical: (f32, f32),
    clip: Option<[i32; 5]>,
    timer: u32,
    tracking: bool,
    drag: Option<(POINT, RECT)>,
}
impl Window {
    pub fn new(width: f32, height: f32) -> Result<Self> {
        unsafe {
            let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            let class = w!("LumiMusic.3.NativeSurface");
            let instance = HINSTANCE(GetModuleHandleW(None)?.0);
            let wc = WNDCLASSW {
                lpfnWndProc: Some(proc),
                lpszClassName: class,
                hInstance: instance,
                hCursor: LoadCursorW(None, IDC_ARROW)?,
                ..Default::default()
            };
            if RegisterClassW(&wc) == 0 {
                return Err(Error::from_thread());
            }
            let work = work_at(POINT::default())?;
            let scale = GetDpiForSystem() as f32 / 96.;
            let size = (
                (width * scale).round() as i32,
                (height * scale).round() as i32,
            );
            let hwnd = CreateWindowExW(
                WS_EX_NOREDIRECTIONBITMAP | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE,
                class,
                w!("Lumi Music 3.1"),
                WS_POPUP,
                (work.left + work.right - size.0) / 2,
                work.top + (14. * scale) as i32,
                size.0,
                size.1,
                None,
                None,
                Some(instance),
                None,
            )?;
            let mut this = Self {
                hwnd,
                scale,
                size,
                logical: (width, height),
                clip: None,
                timer: 0,
                tracking: false,
                drag: None,
            };
            this.adjust()?;
            Ok(this)
        }
    }
    pub fn hwnd(&self) -> HWND {
        self.hwnd
    }
    pub fn scale(&self) -> f32 {
        self.scale
    }
    pub fn size(&self) -> (u32, u32) {
        (self.size.0 as u32, self.size.1 as u32)
    }
    pub fn waker(&self) -> Waker {
        Waker(self.hwnd.0 as isize)
    }
    pub fn show(&self) -> Result<()> {
        unsafe {
            SetWindowPos(
                self.hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOMOVE | SWP_NOSIZE,
            )
        }
    }
    pub fn clip(&mut self, x: f32, y: f32, width: f32, height: f32, r: f32) -> Result<()> {
        let px = |v: f32| (v * self.scale).round() as i32;
        let args = [
            px(x),
            px(y),
            px(x + width) + 1,
            px(y + height) + 1,
            px(2. * r),
        ];
        if self.clip == Some(args) {
            return Ok(());
        }
        let [a, b, c, d, e] = args;
        unsafe {
            let region = CreateRoundRectRgn(a, b, c, d, e, e);
            if region.is_invalid() {
                return Err(Error::from_thread());
            }
            if SetWindowRgn(self.hwnd, Some(region), true) == 0 {
                let _ = DeleteObject(region.into());
                return Err(Error::from_thread());
            }
        }
        self.clip = Some(args);
        Ok(())
    }
    pub fn interval(&mut self, ms: u32) {
        if ms == self.timer {
            return;
        }
        unsafe {
            if ms == 0 {
                let _ = KillTimer(Some(self.hwnd), 1);
            } else {
                SetTimer(Some(self.hwnd), 1, ms, None);
            }
        }
        self.timer = ms;
    }
    pub fn start_drag(&mut self) -> Result<()> {
        let (mut pt, mut rc) = (POINT::default(), RECT::default());
        unsafe {
            GetCursorPos(&mut pt)?;
            GetWindowRect(self.hwnd, &mut rc)?;
        }
        self.drag = Some((pt, rc));
        Ok(())
    }
    pub fn drag(&self) -> Result<bool> {
        let Some((start, rc)) = self.drag else {
            return Ok(false);
        };
        let mut pt = POINT::default();
        unsafe {
            GetCursorPos(&mut pt)?;
        }
        let (dx, dy) = (pt.x - start.x, pt.y - start.y);
        if ((dx.abs() + dy.abs()) as f32) < 4. * self.scale {
            return Ok(false);
        }
        self.place(work_at(pt)?, rc.left + dx, rc.top + dy)?;
        Ok(true)
    }
    fn place(&self, work: RECT, x: i32, y: i32) -> Result<()> {
        let (w, h) = self.size;
        let x = x.clamp(work.left, (work.right - w).max(work.left));
        let y = y.clamp(work.top, (work.bottom - h).max(work.top));
        unsafe { SetWindowPos(self.hwnd, None, x, y, w, h, SWP_NOACTIVATE | SWP_NOZORDER) }
    }
    fn adjust(&mut self) -> Result<()> {
        let mut rc = RECT::default();
        unsafe {
            GetWindowRect(self.hwnd, &mut rc)?;
            self.scale = (GetDpiForWindow(self.hwnd) as f32 / 96.).max(1.);
        }
        let mid = (rc.left + rc.right) / 2;
        let work = work_at(POINT {
            x: mid,
            y: (rc.top + rc.bottom) / 2,
        })?;
        self.scale = self
            .scale
            .min((work.right - work.left) as f32 / self.logical.0)
            .min((work.bottom - work.top) as f32 / self.logical.1);
        self.size = (
            (self.logical.0 * self.scale).round() as i32,
            (self.logical.1 * self.scale).round() as i32,
        );
        self.clip = None;
        self.place(work, mid - self.size.0 / 2, rc.top)
    }
    pub fn end_capture(&mut self) {
        self.drag = None;
        unsafe {
            if GetCapture() == self.hwnd {
                let _ = ReleaseCapture();
            }
        }
    }
    pub fn event(&mut self) -> Result<Event> {
        let mut msg = MSG::default();
        unsafe {
            loop {
                match GetMessageW(&mut msg, None, 0, 0).0 {
                    0 => return Ok(Event::Close),
                    -1 => return Err(Error::from_thread()),
                    _ => (),
                }
                if msg.hwnd == self.hwnd {
                    let x = msg.lParam.0 as i16 as f32 / self.scale;
                    let y = (msg.lParam.0 >> 16) as i16 as f32 / self.scale;
                    match msg.message {
                        WM_LBUTTONDOWN => {
                            SetCapture(self.hwnd);
                            return Ok(Event::Down(x, y));
                        }
                        WM_LBUTTONUP => {
                            self.end_capture();
                            return Ok(Event::Up(x, y));
                        }
                        WM_MOUSEMOVE => {
                            if msg.wParam.0 & 1 == 0
                                && (self.drag.is_some() || GetCapture() == self.hwnd)
                            {
                                self.end_capture();
                                return Ok(Event::Cancel);
                            }
                            if !self.tracking {
                                let mut t = TRACKMOUSEEVENT {
                                    cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                                    dwFlags: TME_LEAVE,
                                    hwndTrack: self.hwnd,
                                    ..Default::default()
                                };
                                self.tracking = TrackMouseEvent(&mut t).is_ok();
                            }
                            return Ok(Event::Move(x, y));
                        }
                        LEFT => {
                            self.tracking = false;
                            return Ok(Event::Leave);
                        }
                        WAKE => return Ok(Event::Mail),
                        CANCEL => {
                            self.end_capture();
                            return Ok(Event::Cancel);
                        }
                        RESCALE => {
                            self.adjust()?;
                            return Ok(Event::Resize);
                        }
                        WM_TIMER if msg.wParam.0 == 1 => return Ok(Event::Tick),
                        CLOSE => return Ok(Event::Close),
                        _ => (),
                    }
                }
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    }
}
impl Drop for Window {
    fn drop(&mut self) {
        self.interval(0);
        unsafe {
            let _ = DestroyWindow(self.hwnd);
        }
    }
}
