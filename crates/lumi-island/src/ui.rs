// SPDX-License-Identifier: MIT
use lumi_compose::{
    rgba,
    Align::{Center, Left, Right},
    Canvas,
};
use lumi_core::{time, Action, State};
use lumi_voice::Phase;
use std::path::Path;
pub const W: f32 = 512.;
pub const H: f32 = 300.;
const WHITE: u32 = 0xfff8f9ff;
const SUB: u32 = 0xffbcbfd7;
const COOL: u32 = 0xff91e9d1;
const INK: u32 = 0xff132330;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Key {
    #[default]
    None,
    Fold,
    Do(Action),
    Talk,
    Confirm,
    Dismiss,
    Speak,
}
use Action::*;
use Key::*;

#[derive(Clone, Copy)]
pub struct View<'a> {
    pub state: &'a State,
    pub t: f32,
    pub over: Key,
    pub down: Key,
    pub phase: Phase,
    pub transcript: Option<&'a str>,
    pub error: Option<&'a str>,
    pub level: f32,
    pub voice_name: Option<&'a str>,
}
pub fn bounds(t: f32) -> (f32, f32, f32, f32) {
    let w = 340. + (W - 340.) * t;
    ((W - w) * 0.5, w, 66. + (H - 66.) * t, 33. - 6. * t)
}

pub fn mic_hit(x: f32, y: f32) -> bool {
    (169.0..343.).contains(&x) && (241.0..H).contains(&y)
}
pub fn hit(x: f32, y: f32, expanded: bool, phase: Phase, err: bool) -> Key {
    if !expanded {
        if !(86.0..426.).contains(&x) || !(0.0..66.).contains(&y) {
            return None;
        }
        return if x < 301. {
            Fold
        } else if x < 342. {
            Do(Toggle)
        } else if x < 382. {
            Do(Next)
        } else {
            Fold
        };
    }
    if !(0.0..W).contains(&x) || !(0.0..H).contains(&y) {
        return None;
    }
    if y <= 105. {
        return if x >= 452. && y < 60. {
            Fold
        } else if x >= 409. && y < 60. {
            Do(Hide)
        } else if x < 111. {
            Do(Open)
        } else {
            Fold
        };
    }
    let panel = phase != Phase::Idle || err;
    if y < 182. {
        return if !panel { Do(Lyrics) } else { None };
    }
    if y < 241. {
        if panel {
            return match x as i32 {
                28..=148 => Dismiss,
                153..=282 if matches!(phase, Phase::Preview | Phase::Speaking) => Speak,
                286..=484 if phase == Phase::Preview => Confirm,
                _ => None,
            };
        }
        return match x as i32 {
            19..=83 => Do(Like),
            156..=215 => Do(Prev),
            226..=286 => Do(Toggle),
            297..=356 => Do(Next),
            426..=494 => Do(Lyrics),
            _ => None,
        };
    }
    match x as i32 {
        20..=158 => Do(Focus),
        _ if mic_hit(x, y) && matches!(phase, Phase::Idle | Phase::Listening) => Talk,
        354..=492 => Do(Open),
        _ => None,
    }
}

fn tint(col: u32, a: f32) -> u32 {
    (col & 0xffffff) | (((col >> 24) as f32 * a.clamp(0., 1.)) as u32) << 24
}
fn mix(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}
fn art(c: &mut Canvas<'_>, file: &str, x: f32, y: f32, d: f32, r: f32) {
    if !file.is_empty() && c.image(Path::new(file), x, y, d, d, r) {
        return;
    }
    // An original miniature dusk landscape doubles as the no-cover state.
    c.gradient(x, y, d, d, r, 0xff5444af, 0xffff9b83, true);
    c.circle(x + d * 0.62, y + d * 0.40, d * 0.196, 0x4affdeb5);
    c.circle(x + d * 0.62, y + d * 0.40, d * 0.142, 0xffffebbd);
    let n = d.ceil() as i32;
    for i in 1..n {
        let u = i as f32 / n as f32;
        let col = x + u * d;
        let dx = (r - d * u.min(1. - u)).max(0.);
        let low = d - r + (r * r - dx * dx).max(0.).sqrt() - 0.75;
        let peak = (0.515 + 0.06 * (u * 9. - 2.).sin() + 0.047 * (15. * u).sin()) * d;
        let slope = (0.695 + 0.10 * (u * 5.).sin() - 0.09 * u) * d;
        if peak < low {
            c.line(col, y + peak, col, y + low, 2.05, 0xff604576)
        }
        if slope < low {
            c.line(col, y + slope, col, y + low, 2.05, 0xff332c59)
        }
        let shore = (0.80 - 0.08 * (u * 6.).cos()) * d;
        if shore < low {
            c.line(col, y + shore, col, y + low, 2.05, 0xff201e42)
        }
    }
    for (u, v, s) in [
        (0.31, 0.19, 0.012),
        (0.19, 0.34, 0.008),
        (0.83, 0.24, 0.011),
        (0.38, 0.29, 0.01),
    ] {
        c.circle(x + d * u, y + d * v, d * s, WHITE);
    }
    c.stroke(x + 0.5, y + 0.5, d - 1., d - 1., r, 1., 0x36ffffff);
}

fn bars(c: &mut Canvas<'_>, x: f32, y: f32, bands: [f32; 5], a: f32) {
    for (i, n) in bands.into_iter().enumerate() {
        let h = 3. + n * 15.;
        c.rect(x + 5. * i as f32, y - h * 0.5, 2.7, h, 1.35, tint(COOL, a));
    }
}

fn transport(c: &mut Canvas<'_>, v: View<'_>, key: Action, x: f32, y: f32, r: f32, a: f32) {
    let over = v.over == Do(key);
    let r = if v.down == Do(key) { r * 0.9 } else { r };
    let k = r / 22.;
    let color = tint(if key == Toggle { INK } else { WHITE }, a);
    if key == Toggle {
        c.circle(x, y, r, tint(if over { WHITE } else { COOL }, a));
        if v.state.playing {
            for offset in [-5.9, 1.8] {
                c.rect(x + offset * k, y - 7. * k, k * 4.1, k * 14., k * 1.3, color)
            }
            return;
        }
    } else if over {
        c.circle(x, y, r, tint(0x20ffffff, a))
    }
    let sign = if key == Prev { -1. } else { 1. };
    let offset = if key == Toggle { 1.8 } else { -1. };
    for i in 0..14 {
        let t = i as f32 / 14.;
        let h = (1. - t) * 7. * k;
        let x = x + sign * (offset - 6. + 12. * t) * k;
        c.line(x, y - h, x, y + h, 1.5 * k, color)
    }
    if key != Toggle {
        c.rect(
            x + (sign * 7. - 1.3) * k,
            y - 7.5 * k,
            2.6 * k,
            15. * k,
            k,
            color,
        )
    }
}

fn pill(
    c: &mut Canvas<'_>,
    v: View<'_>,
    key: Key,
    x: f32,
    w: f32,
    y: f32,
    text: &str,
    highlight: bool,
    a: f32,
) {
    let active = v.over == key;
    let base = if v.down == key {
        0x52ffffff
    } else if active {
        0x30ffffff
    } else if highlight {
        0x2491e9d1
    } else {
        0x12ffffff
    };
    c.rect(x, y, w, 36., 14., tint(base, a));
    let mic = key == Talk;
    if mic {
        let cx = x + 36.;
        c.stroke(cx - 3., y + 9., 6., 11., 3., 1.6, tint(COOL, a));
        c.line(cx, y + 23., cx, y + 27., 1.6, tint(COOL, a));
        for i in -9..9 {
            let angle = i as f32 * 0.175;
            let arc = |a: f32| (cx + a.sin() * 6., y + 17. + 6. * a.cos());
            let ((x0, y0), (x1, y1)) = (arc(angle), arc(angle + 0.175));
            c.line(x0, y0, x1, y1, 1.5, tint(COOL, a));
        }
    }
    let off = if mic { 20. } else { 0. };
    c.text(
        text,
        x + off,
        y,
        w - off,
        36.,
        13.,
        600,
        tint(if highlight { COOL } else { WHITE }, a),
        Center,
    )
}

/// Keep the newest characters visible during dictation. Never use this
/// abbreviated string for matching commands or updating the draft.
fn caption(text: &str, live: bool) -> std::borrow::Cow<'_, str> {
    use std::borrow::Cow;
    const LIMIT: usize = 24;
    let mut chars = text.char_indices();
    if chars.nth(LIMIT).is_none() {
        return Cow::Borrowed(text);
    }
    if live {
        let i = text.char_indices().rev().nth(LIMIT - 2).unwrap().0;
        Cow::Owned(format!("…{}", &text[i..]))
    } else {
        let i = text.char_indices().nth(LIMIT - 1).unwrap().0;
        Cow::Owned(format!("{}…", &text[..i]))
    }
}

fn speech(c: &mut Canvas<'_>, v: View<'_>, a: f32) {
    let (suggestion, confirm) = lumi_core::suggestion(v.transcript.unwrap_or(""));
    let header = if suggestion == Draft {
        "识别结果 · 确认后填入草稿"
    } else {
        "本地口令 · 确认后执行"
    };
    let (label, value) = match v.phase {
        Phase::Listening => ("正在聆听", v.transcript.unwrap_or("请说话…")),
        Phase::Transcribing => ("正在转写", v.transcript.unwrap_or("正在整理识别结果…")),
        Phase::Preview => (header, v.transcript.unwrap_or("")),
        Phase::Speaking => ("正在试听", v.transcript.unwrap_or("")),
        Phase::Idle => ("语音提示", v.error.unwrap_or("请重试")),
    };
    let label = if v.phase == Phase::Idle {
        label
    } else {
        v.error.unwrap_or(label)
    };
    let accent = if v.error.is_some() { 0xffffc8a3 } else { COOL };
    let live = matches!(v.phase, Phase::Listening | Phase::Transcribing);
    c.text(
        label,
        28.,
        105.,
        456.,
        24.,
        12.,
        600,
        tint(accent, a),
        Center,
    );
    c.text(
        &caption(value, live),
        24.,
        128.,
        464.,
        36.,
        if v.phase == Phase::Idle { 15. } else { 17. },
        600,
        tint(WHITE, a),
        Center,
    );
    if v.phase == Phase::Listening {
        for i in 0..26 {
            let fill = if (i as f32) < 26. * v.level {
                COOL
            } else {
                0x25ffffff
            };
            c.rect(179. + 6. * i as f32, 171., 4., 8., 2., tint(fill, a));
        }
    } else if matches!(v.phase, Phase::Preview | Phase::Speaking) {
        if let Some(name) = v.voice_name {
            let label = format!("音色 · {}", name);
            c.text(&label, 28., 162., 456., 20., 11., 400, tint(SUB, a), Center);
        }
    }
    pill(c, v, Dismiss, 28., 120., 192., "取消", false, a);
    if v.phase == Phase::Listening {
        let help = if v.down == Talk {
            if v.over == Talk {
                "松开转写，移出按钮松开取消"
            } else {
                "松开取消，移回按钮继续"
            }
        } else {
            "说完后稍作停顿即可转写"
        };
        c.text(help, 164., 192., 318., 36., 12., 400, tint(SUB, a), Center);
    }
    if matches!(v.phase, Phase::Preview | Phase::Speaking) {
        pill(
            c,
            v,
            Speak,
            156.,
            124.,
            192.,
            if v.phase == Phase::Speaking {
                "停止试听"
            } else {
                "试听"
            },
            false,
            a,
        );
        if v.phase == Phase::Preview {
            pill(c, v, Confirm, 288., 196., 192., confirm, true, a)
        }
    }
}
pub fn paint(c: &mut Canvas<'_>, v: View<'_>) {
    let s = v.state;
    let t = v.t;
    let (x, w, h, r) = bounds(t);
    c.gradient(
        x,
        0.,
        w,
        h,
        r,
        rgba(48, 46, 76, 242),
        rgba(20, 24, 39, 247),
        true,
    );
    c.stroke(x + 0.75, 0.75, w - 1.5, h - 1.5, r - 0.5, 1., 0x47dedbff);
    let ax = x + mix(10., 24., t);
    let size = mix(46., 76., t);
    art(c, &s.art, ax, mix(10., 20., t), size, mix(23., 16., t));
    let tx = ax + size + mix(12., 18., t);
    let title = if s.title.is_empty() {
        "Lumi Music"
    } else {
        &s.title
    };
    let sub = if !s.has_track {
        "打开音乐库，选择歌曲"
    } else if s.artist.is_empty() {
        "本地音乐"
    } else {
        &s.artist
    };
    c.text(
        title,
        tx,
        mix(11., 36., t),
        mix(114., 277., t),
        mix(23., 33., t),
        mix(15., 22., t),
        700,
        WHITE,
        Left,
    );
    c.text(
        sub,
        tx,
        mix(34., 68., t),
        mix(140., 288., t),
        21.,
        mix(11., 13., t),
        400,
        SUB,
        Left,
    );
    let mini = (1. - t * 3.).max(0.);
    if mini > 0. {
        bars(c, 271., 23., s.bands, mini);
        transport(c, v, Toggle, 322., 33., 17., mini);
        transport(c, v, Next, 362., 33., 16., mini);
        let col = tint(if v.over == Fold { COOL } else { SUB }, mini);
        c.line(392., 31., 398., 37., 1.8, col);
        c.line(398., 37., 404., 31., 1.8, col);
    }
    let a = ((t - 0.82) / 0.18).clamp(0., 1.);
    if a <= 0. {
        return;
    }
    bars(c, 118., 26., s.bands, a);
    let tag = if s.playing {
        "正在播放"
    } else if s.has_track {
        "已暂停"
    } else {
        "LUMI  MUSIC   /   3.1"
    };
    c.text(tag, 148., 16., 244., 20., 11., 600, tint(COOL, a), Left);
    for (x, key) in [(430., Do(Hide)), (470., Fold)] {
        if v.over == key {
            c.circle(x, 36., 16., tint(0x20ffffff, a))
        }
        let col = tint(SUB, a);
        if key == Fold {
            c.line(x - 6., 39., x, 33., 1.75, col);
            c.line(x, 33., x + 6., 39., 1.75, col)
        } else {
            c.line(x - 5., 31., x + 5., 41., 1.65, col);
            c.line(x - 5., 41., x + 5., 31., 1.65, col)
        }
    }
    if v.phase != Phase::Idle || v.error.is_some() {
        speech(c, v, a);
    } else {
        let lyric = if !s.lyric.is_empty() {
            &s.lyric
        } else if s.has_track {
            "纯音乐或暂无同步歌词"
        } else {
            "点右下角「主窗口」开始播放"
        };
        c.text(
            lyric,
            22.,
            104.,
            468.,
            27.,
            16.,
            600,
            tint(if v.over == Do(Lyrics) { COOL } else { WHITE }, a),
            Center,
        );
        c.text(
            &s.next_lyric,
            22.,
            130.,
            468.,
            21.,
            12.,
            400,
            tint(SUB, a),
            Center,
        );
        c.text(
            &time(s.position),
            25.,
            155.,
            44.,
            22.,
            11.,
            500,
            tint(SUB, a),
            Left,
        );
        c.text(
            &time(s.duration),
            443.,
            155.,
            44.,
            22.,
            11.,
            500,
            tint(SUB, a),
            Right,
        );
        c.rect(72., 164., 368., 3., 1.5, tint(0x33ffffff, a));
        if s.duration > 0. {
            let fill = 368. * (s.position / s.duration).clamp(0., 1.) as f32;
            c.gradient(
                72.,
                164.,
                fill.max(1.),
                3.,
                1.5,
                tint(0xffab9bff, a),
                tint(COOL, a),
                false,
            );
            c.circle(72. + fill, 165.5, 3.7, tint(COOL, a));
        }
        let heart = if s.liked {
            0xffff92ad
        } else if v.over == Do(Like) {
            WHITE
        } else {
            SUB
        };
        c.text(
            if s.liked { "♥" } else { "♡" },
            21.,
            188.,
            60.,
            40.,
            23.,
            500,
            tint(heart, a),
            Center,
        );
        for (key, x) in [(Prev, 186.), (Toggle, 256.), (Next, 326.)] {
            transport(c, v, key, x, 208., if key == Toggle { 23. } else { 20. }, a)
        }
        c.stroke(
            449.,
            197.,
            23.,
            22.,
            6.,
            1.4,
            tint(if v.over == Do(Lyrics) { COOL } else { SUB }, a),
        );
        c.text("词", 449., 197., 23., 22., 13., 600, tint(WHITE, a), Center);
    }
    pill(c, v, Do(Focus), 21., 137., 245., &s.focus_label(), false, a);
    let mic = match v.phase {
        Phase::Listening => {
            if v.down != Talk {
                "正在聆听"
            } else if v.over == Talk {
                "松开转写"
            } else {
                "松开取消"
            }
        }
        Phase::Transcribing => "转写中",
        Phase::Preview | Phase::Speaking => "语音预览",
        _ => "按住说话",
    };
    pill(c, v, Talk, 169., 174., 245., mic, true, a);
    pill(c, v, Do(Open), 354., 137., 245., "主窗口  ↗", false, a);
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn live_caption_preserves_recent_speech_without_reclassifying_commands() {
        let text = "不要把比较长的说话内容裁剪成简短的播放口令，尤其是最后的几个字🎧下一首";
        let live = caption(text, true);
        assert!(live.ends_with("🎧下一首"));
        assert!(live.starts_with('…'));
        assert_eq!(live.chars().count(), 24);
        assert!(caption(text, false).starts_with("不要"));
        assert_eq!(caption("语音预览", true), "语音预览");
        assert_eq!(lumi_core::suggestion(text).0, Draft);
    }
    #[test]
    fn release_outside_mic_cancels_even_after_a_preview_arrives() {
        assert!(mic_hit(171., 244.));
        assert!(!mic_hit(343., 244.));
        assert!(!mic_hit(170., 235.));
        assert_eq!(hit(200., 260., true, Phase::Preview, false), None);
        assert_eq!(hit(200., 260., true, Phase::Transcribing, false), None);
    }
    #[test]
    fn controls_match_rendered_positions() {
        for (x, y, k) in [
            (50., 210., Do(Like)),
            (256., 208., Do(Toggle)),
            (194., 260., Talk),
            (437., 260., Do(Open)),
            (50., 260., Do(Focus)),
            (470., 40., Fold),
            (430., 38., Do(Hide)),
        ] {
            assert_eq!(hit(x, y, true, Phase::Idle, false), k)
        }
        assert_eq!(hit(322., 33., false, Phase::Idle, false), Do(Toggle));
        assert_eq!(hit(364., 33., false, Phase::Idle, false), Do(Next));
    }
    #[test]
    fn only_preview_permits_confirm() {
        for p in [
            Phase::Idle,
            Phase::Listening,
            Phase::Speaking,
            Phase::Transcribing,
            Phase::Preview,
        ] {
            assert_eq!(
                hit(362., 210., true, p, false) == Confirm,
                p == Phase::Preview
            );
        }
    }
}
