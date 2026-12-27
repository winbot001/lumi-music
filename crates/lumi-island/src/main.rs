#![windows_subsystem = "windows"]
mod ui;
use lumi_compose::Renderer;
use lumi_core::{receive, send, Action, Packet, State};
use lumi_motion::Spring;
use lumi_platform::{animations, Event, Window};
use lumi_voice::{Phase, Voice};
use std::{env, io, path::Path, sync::mpsc, thread, time::Instant};
use ui::{Key, View, H, W};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn main() -> Result<()> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if let [cmd, dir] = args.as_slice() {
        if cmd == "--export" {
            return export(Path::new(dir));
        }
    }
    if args.first().is_none_or(|s| s != "--stdio") {
        return Ok(());
    }
    run(args.get(1).is_some_and(|s| s == "--probe"))
}

fn export(folder: &Path) -> Result<()> {
    std::fs::create_dir_all(folder)?;
    let state = State {
        title: "暮色航线".into(),
        artist: "Lumi  ·  夜航电台".into(),
        has_track: true,
        playing: true,
        liked: true,
        position: 93.,
        duration: 237.,
        bands: [0.28, 0.81, 0.53, 0.96, 0.35],
        focus_phase: "focusing".into(),
        focus_left: 1053,
        lyric: "让晚风把今天轻轻合上".into(),
        next_lyric: "天边的星光为我点亮".into(),
        ..Default::default()
    };
    for (name, t, phase) in [
        ("mini", 0., Phase::Idle),
        ("player", 1., Phase::Idle),
        ("voice", 1., Phase::Preview),
    ] {
        let mut r = Renderer::headless(1024, if t == 0. { 132 } else { 600 }, 2.)?;
        let v = View {
            state: &state,
            t,
            phase,
            over: Key::None,
            down: Key::None,
            error: None,
            level: 0.,
            transcript: Some("帮我挑几首适合晚上专注的音乐"),
        };
        r.draw(|c| ui::paint(c, v))?;
        r.save_png(folder.join(format!("{name}.png")))?;
    }
    Ok(())
}

fn run(probe: bool) -> Result<()> {
    let mut window = Window::new(W, H)?;
    let (w, h) = window.size();
    let mut renderer = Renderer::new(window.hwnd(), w, h, window.scale())?;
    let _ = renderer.set_glass(Some(0.));
    let helper = env::current_exe()?
        .parent()
        .ok_or("missing executable path")?
        .join("resources/app/tools/voice-local.ps1");
    let mut voice = Voice::new(helper);
    let (tx, rx) = mpsc::sync_channel(32);
    let wake = window.waker();
    thread::spawn(move || {
        let _ = receive(io::stdin().lock(), |p| tx.send(p).is_ok() && wake.wake());
        drop(tx);
        wake.wake();
    });
    let mut state = State::default();
    let mut spring = Spring::default();
    let mut last = Instant::now();
    let (mut shown, mut expanded, mut dragged) = (false, false, false);
    let (mut over, mut down) = (Key::None, Key::None);
    let mut motion = animations();
    fn cmd(action: Action, text: Option<&str>) -> io::Result<()> {
        send(io::stdout().lock(), action, text)
    }
    'events: loop {
        let e = window.event()?;
        let now = Instant::now();
        spring.step(now.duration_since(last).as_secs_f32());
        last = now;
        let changed = voice.poll();
        let hit = |x, y| {
            if spring.active() {
                if y < 60. && (110.0..302.).contains(&x) {
                    Key::Fold
                } else {
                    Key::None
                }
            } else {
                ui::hit(x, y, expanded, voice.phase(), voice.error().is_some())
            }
        };
        let mut first = false;
        match e {
            Event::Close => break,
            Event::Mail => {
                let mut got = false;
                loop {
                    let p = match rx.try_recv() {
                        Err(mpsc::TryRecvError::Disconnected) => break 'events,
                        Err(mpsc::TryRecvError::Empty) => break,
                        Ok(p) => p,
                    };
                    got = true;
                    first |= !shown && matches!(p, Packet::State(_));
                    if !state.update(p) {
                        break 'events;
                    }
                }
                if !got && !changed && !spring.active() {
                    continue;
                }
            }
            Event::Resize => {
                let (w, h) = window.size();
                renderer.resize(w, h, window.scale())?;
                let _ = renderer.set_glass(Some(0.));
                motion = animations();
                spring.aim(if expanded { 1. } else { 0. }, motion);
            }
            Event::Down(x, y) => {
                down = hit(x, y);
                over = down;
                dragged = false;
                if down == Key::Fold {
                    window.start_drag()?
                }
                if down == Key::Talk && !probe {
                    voice.press()
                }
            }
            Event::Up(x, y) => {
                let key = std::mem::take(&mut down);
                over = hit(x, y);
                if key == Key::Talk {
                    if ui::mic_hit(x, y) {
                        voice.release()
                    } else {
                        voice.cancel()
                    }
                } else if !dragged && key == over && !probe {
                    match key {
                        Key::Fold => {
                            if expanded {
                                voice.cancel()
                            }
                            expanded = !expanded;
                            over = Key::None;
                            spring.aim(if expanded { 1. } else { 0. }, motion);
                        }
                        Key::Do(a) => cmd(a, None)?,
                        Key::Dismiss => voice.cancel(),
                        Key::Confirm => {
                            if let Some(s) = voice.confirm() {
                                let (action, _) = lumi_core::suggestion(&s);
                                cmd(action, (action == Action::Draft).then_some(s.as_str()))?
                            }
                        }
                        Key::Speak => {
                            if voice.phase() == Phase::Speaking {
                                voice.stop()
                            } else if let Some(s) = voice.preview().map(str::to_owned) {
                                voice.speak(&s)
                            }
                        }
                        _ => (),
                    }
                }
            }
            Event::Cancel => {
                if down == Key::None {
                    continue;
                }
                if down == Key::Talk {
                    voice.cancel()
                }
                down = Key::None;
                over = Key::None;
            }
            Event::Move(x, y) => {
                if down == Key::Fold {
                    dragged |= window.drag()?;
                }
                let new = hit(x, y);
                if new == over && !changed && !spring.active() {
                    continue;
                }
                over = new;
            }
            Event::Leave => {
                over = Key::None;
                if down == Key::Talk {
                    voice.cancel();
                    down = Key::None;
                    window.end_capture();
                }
            }
            Event::Tick => (),
        }
        if !shown && !first {
            continue;
        }
        let t = spring.value().clamp(0., 1.);
        let (x, w, h, r) = ui::bounds(t);
        window.clip(x, 0., w, h, r)?;
        let v = View {
            state: &state,
            t,
            over,
            down,
            phase: voice.phase(),
            level: voice.level(),
            transcript: voice.preview(),
            error: voice.error(),
        };
        renderer.draw(|c| ui::paint(c, v))?;
        if first {
            if !probe {
                if motion {
                    let _ = renderer.fade_to(0., 0);
                }
                window.show()?;
                if motion {
                    let _ = renderer.fade_to(1., 180);
                }
            } else {
                window.clip(0., 0., W, H, 27.)?;
                renderer.draw(|c| ui::paint(c, View { t: 1., ..v }))?;
            }
            shown = true;
            cmd(Action::Ready, None)?;
        }
        window.interval(if spring.active() {
            16
        } else if matches!(
            v.phase,
            Phase::Listening | Phase::Speaking | Phase::Transcribing
        ) {
            40
        } else {
            0
        });
    }
    voice.cancel();
    Ok(())
}
