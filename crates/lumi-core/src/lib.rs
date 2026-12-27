//! Wire types shared by the player bridge and the native surface. No UI dependencies.
use serde::{Deserialize, Serialize};
use std::io::{self, BufRead, Write};

pub const MAX_PACKET: usize = 32 * 1024;

#[derive(Debug, Default, Clone, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct State {
    pub title: String,
    pub artist: String,
    pub has_track: bool,
    pub playing: bool,
    pub liked: bool,
    pub position: f64,
    pub duration: f64,
    pub art: String,
    pub lyric: String,
    pub next_lyric: String,
    pub focus_phase: String,
    pub focus_left: u32,
    pub bands: [f32; 5],
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Packet {
    State(Box<State>),
    Levels { bands: [f32; 5] },
    Shutdown,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Action {
    Ready,
    Prev,
    Toggle,
    Next,
    Like,
    Open,
    Lyrics,
    Focus,
    Hide,
    Draft,
    Pause,
    Resume,
    FocusStart,
    FocusPause,
    FocusResume,
}

/// Whitelist exact phrases only. The caller must display this choice before sending.
pub fn suggestion(text: &str) -> (Action, &'static str) {
    use Action::*;
    match text.trim().trim_end_matches(['。', '！', '!', '.']).trim() {
        "下一首" | "下一首歌" => (Next, "确认 · 下一首"),
        "上一首" | "上一首歌" => (Prev, "确认 · 上一首"),
        "暂停播放" | "暂停音乐" => (Pause, "确认 · 暂停播放"),
        "继续播放" | "继续音乐" => (Resume, "确认 · 继续播放"),
        "开始专注" => (FocusStart, "确认 · 开始专注"),
        "暂停专注" => (FocusPause, "确认 · 暂停专注"),
        "继续专注" => (FocusResume, "确认 · 继续专注"),
        "打开主窗口" => (Open, "确认 · 打开主窗口"),
        _ => (Draft, "填入聊天草稿"),
    }
}

pub fn send(mut to: impl Write, action: Action, draft: Option<&str>) -> io::Result<()> {
    let mut msg = serde_json::json!({"type":"command","action":action});
    if action == Action::Draft {
        let text = draft.unwrap_or("").trim();
        if text.is_empty() || text.encode_utf16().count() > 1000 {
            return Err(io::Error::other("invalid draft length"));
        }
        msg["text"] = text.into();
    }
    serde_json::to_writer(&mut to, &msg)?;
    to.write_all(b"\n")?;
    to.flush()
}

/// Bound every line even if the other process dies in the middle of a write.
pub fn receive(mut reader: impl BufRead, mut sink: impl FnMut(Packet) -> bool) -> io::Result<()> {
    use std::io::Read;
    let mut bytes = Vec::new();
    loop {
        bytes.clear();
        let size = reader
            .by_ref()
            .take(MAX_PACKET as u64 + 1)
            .read_until(b'\n', &mut bytes)?;
        if size == 0 {
            return Ok(());
        }
        if size > MAX_PACKET {
            return Err(io::Error::other("packet too large"));
        }
        if let Ok(p) = serde_json::from_slice::<Packet>(&bytes) {
            let quit = matches!(p, Packet::Shutdown);
            if !sink(p) || quit {
                return Ok(());
            }
        }
    }
}
impl State {
    pub fn update(&mut self, packet: Packet) -> bool {
        match packet {
            Packet::Shutdown => return false,
            Packet::Levels { bands } => self.bands = bands,
            Packet::State(s) => {
                *self = *s;
                self.duration = self.duration.max(0.);
                self.position = self.position.clamp(0., self.duration);
                self.playing &= self.has_track;
                if !self.art.is_empty() && !valid_art(&self.art) {
                    self.art.clear()
                }
            }
        }
        for n in &mut self.bands {
            *n = if self.playing { n.clamp(0., 1.) } else { 0. }
        }
        true
    }
    pub fn focus_label(&self) -> String {
        let mode = match self.focus_phase.as_str() {
            "focusing" => "专注",
            "paused" => "继续",
            "breaking" => "休息",
            _ => return "开始专注".into(),
        };
        format!("{mode} {}", time(self.focus_left as f64))
    }
}

fn valid_art(value: &str) -> bool {
    use std::path::Path;
    let path = Path::new(value);
    if !path.is_absolute()
        || value.starts_with(['\\', '/'])
        || value.contains("..")
        || !matches!(
            path.extension().and_then(|v| v.to_str()),
            Some("jpg" | "png")
        )
    {
        return false;
    }
    let Some(folder) = path.parent() else {
        return false;
    };
    let Some(code) = path
        .file_stem()
        .and_then(|v| v.to_str())
        .and_then(|v| v.strip_prefix("cover-"))
    else {
        return false;
    };
    code.len() == 16 && code.bytes().all(|b| b.is_ascii_hexdigit()) && folder.ends_with("covers")
}

pub fn time(seconds: f64) -> String {
    let t = seconds as u32;
    format!("{:02}:{:02}", t / 60, t % 60)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn voice_never_guesses_or_composes_commands() {
        for (input, output) in [
            (" 下一首。", Action::Next),
            ("继续播放", Action::Resume),
            ("不要暂停音乐", Action::Draft),
            ("上一首和下一首", Action::Draft),
            ("发送消息", Action::Draft),
        ] {
            assert_eq!(suggestion(input).0, output);
        }
        let mut v = Vec::new();
        send(&mut v, suggestion("开始专注！").0, None).unwrap();
        let msg: serde_json::Value = serde_json::from_slice(&v).unwrap();
        assert_eq!(msg["action"], "focus-start");
        assert!(msg.get("text").is_none());
    }
    #[test]
    fn wire_format() {
        let mut s = State::default();
        let raw = concat!(
            "junk\n",
            r#"{"type":"state","version":1,"title":"测试 🎧","playing":true,"hasTrack":true,"focusPhase":"paused","focusLeft":61,"duration":5,"position":12}"#,
            "\n",
            r#"{"type":"levels","bands":[0,1.5,0.1,-1,0.4]}"#,
            "\n"
        );
        receive(raw.as_bytes(), |p| s.update(p)).unwrap();
        assert_eq!(
            (&*s.title, s.position, &*s.focus_label()),
            ("测试 🎧", 5., "继续 01:01")
        );
        assert_eq!(s.bands, [0., 1., 0.1, 0., 0.4]);
    }
    #[test]
    fn overlong_and_invalid() {
        assert!(receive(vec![b' '; MAX_PACKET + 1].as_slice(), |_| true).is_err());
        assert!(!valid_art("https://example.test/a.jpg"));
        assert!(!valid_art(
            r"\\server\data\covers\cover-0123456789abcdef.png"
        ));
        #[cfg(windows)]
        assert!(valid_art(
            r"D:\Lumi Music 3.0\covers\cover-0123456789abcdef.jpg"
        ));
    }
    #[test]
    fn draft_is_one_line_only() {
        let mut v = Vec::new();
        assert!(send(&mut v, Action::Draft, Some("  ")).is_err());
        send(&mut v, Action::Draft, Some("第 1 行\n第 2 行")).unwrap();
        assert_eq!(v.iter().filter(|b| **b == 10).count(), 1);
        let msg: serde_json::Value = serde_json::from_slice(&v).unwrap();
        assert_eq!(msg["text"], "第 1 行\n第 2 行");
    }
}
