// SPDX-License-Identifier: MIT OR Apache-2.0
//! Strict local transport for the bundled, signed Lumi 2.1 System.Speech script.

use crate::{audio, Result};
const UNAVAILABLE: &str = "本机识别不可用，请检查 Windows 简体中文语音包和脚本策略";
const OUTPUT_LIMIT: usize = 8192;

fn decode(response: &[u8]) -> Result<String> {
    if response.len() > OUTPUT_LIMIT {
        return Err(UNAVAILABLE);
    }
    let bytes = response.strip_prefix(b"\xef\xbb\xbf").unwrap_or(response);
    let reply: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| UNAVAILABLE)?;
    if reply["culture"] != "zh-CN" {
        return Err(UNAVAILABLE);
    }
    if reply["ok"] != true || reply["reason"] != "completed" {
        return Err(match reply["reason"].as_str() {
            Some("empty-transcript") => audio::EMPTY,
            Some("local-recognizer-unavailable") => "请先在 Windows 中安装简体中文语音识别",
            _ => UNAVAILABLE,
        });
    }
    let text: String = reply["text"]
        .as_str()
        .ok_or(UNAVAILABLE)?
        .chars()
        .take(220)
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let text = text.trim();
    if text.is_empty() {
        Err(audio::EMPTY)
    } else {
        Ok(text.to_owned())
    }
}

#[cfg(windows)]
pub use windows_helper::{check, transcribe};

#[cfg(windows)]
mod windows_helper {
    use super::*;
    use crate::cancelled;
    use std::{
        ffi::OsString,
        fs::{File, OpenOptions},
        io::{Read, Write},
        os::windows::{ffi::OsStringExt, fs::OpenOptionsExt, process::CommandExt},
        path::{Component, Path, PathBuf, Prefix},
        process::{Command, Stdio},
        sync::atomic::AtomicU8,
        thread,
        time::{Duration, Instant},
    };
    use windows::Win32::System::SystemInformation::GetSystemDirectoryW;

    const SIGNED: &[u8] = include_bytes!("../../../tools/voice-local.ps1");
    const UNVERIFIED: &str = "本机语音助手缺失或已变更，请恢复原版程序";
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    pub struct Verified<'a> {
        path: &'a Path,
        _lock: File,
    }

    /// Deny write/delete sharing for the entire session and check the exact
    /// script included at build time. This does not replace Windows policy.
    pub fn check(path: &Path) -> Result<Verified<'_>> {
        if !path.is_absolute()
            || !matches!(path.components().next(),
            Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        {
            return Err(UNVERIFIED);
        }
        let mut file = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(path)
            .map_err(|_| UNVERIFIED)?;
        let mut script = Vec::new();
        (&mut file)
            .take(SIGNED.len() as u64 + 1)
            .read_to_end(&mut script)
            .map_err(|_| UNVERIFIED)?;
        if script != SIGNED {
            return Err(UNVERIFIED);
        }
        Ok(Verified { path, _lock: file })
    }

    fn powershell() -> Result<PathBuf> {
        let mut dir = [0; 512];
        // SAFETY: the API receives the length of the writable UTF-16 slice.
        let n = unsafe { GetSystemDirectoryW(Some(&mut dir)) } as usize;
        if n == 0 || n >= dir.len() {
            return Err(UNAVAILABLE);
        }
        Ok(PathBuf::from(OsString::from_wide(&dir[..n]))
            .join(r"WindowsPowerShell\v1.0\powershell.exe"))
    }

    pub fn transcribe(verified: Verified<'_>, signal: &AtomicU8, pcm: Vec<i16>) -> Result<String> {
        let wav = audio::wave(&pcm)?;
        if cancelled(signal) {
            return Err("已取消");
        }
        let mut child = Command::new(powershell()?)
            .args(["-NoProfile", "-NonInteractive", "-File"])
            .arg(verified.path)
            .args(["-Mode", "transcribe"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| UNAVAILABLE)?;
        // Neither a full stdin pipe nor a slow engine may prevent cancellation.
        let mut input = child.stdin.take().expect("piped stdin");
        let mut output = child
            .stdout
            .take()
            .expect("piped stdout")
            .take(OUTPUT_LIMIT as u64 + 1);
        let writer = thread::spawn(move || input.write_all(&wav));
        let reader = thread::spawn(move || {
            let mut response = Vec::new();
            output.read_to_end(&mut response).map(|_| response)
        });
        let start = Instant::now();
        let status = loop {
            if cancelled(signal) || start.elapsed() >= Duration::from_secs(35) {
                break Err("本机语音识别已取消或超时");
            }
            match child.try_wait() {
                Ok(Some(code)) if code.success() => break Ok(()),
                Err(_) | Ok(Some(_)) => break Err(UNAVAILABLE),
                Ok(None) => thread::sleep(Duration::from_millis(20)),
            }
        };
        if status.is_err() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let wrote = writer.join();
        let read = reader.join();
        status?;
        // A missing recognizer may return its own diagnostic before consuming
        // stdin. Accept a successful transcript only after a complete write.
        let response = read.map_err(|_| UNAVAILABLE)?.map_err(|_| UNAVAILABLE)?;
        let text = decode(&response)?;
        wrote.map_err(|_| UNAVAILABLE)?.map_err(|_| UNAVAILABLE)?;
        Ok(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_text_and_limits_length_without_splitting_characters() {
        let json = serde_json::json!({
            "culture":"zh-CN", "reason":"completed", "ok":true,
            "text":format!("下一首\n{}", "好".repeat(260))
        });
        let result = decode(json.to_string().as_bytes()).unwrap();
        assert!(result.starts_with("下一首 好"));
        assert_eq!(result.chars().count(), 220);
    }

    #[test]
    fn accepts_only_a_successful_chinese_local_reply() {
        let mut reply = serde_json::json!({
            "culture":"zh-CN", "reason":"completed", "ok":true, "text":"  播放  "
        });
        let decode_json = |v: &serde_json::Value| decode(v.to_string().as_bytes());
        assert_eq!(decode_json(&reply).unwrap(), "播放");
        reply["culture"] = "en-US".into();
        assert_eq!(decode_json(&reply), Err(UNAVAILABLE));
        reply["culture"] = "zh-CN".into();
        reply["ok"] = false.into();
        assert_eq!(decode_json(&reply), Err(UNAVAILABLE));
        reply["reason"] = "empty-transcript".into();
        assert_eq!(decode_json(&reply), Err(audio::EMPTY));
        assert_eq!(decode(&[0; OUTPUT_LIMIT + 1]), Err(UNAVAILABLE));
        assert_eq!(decode(b"not json"), Err(UNAVAILABLE));
    }

    #[cfg(windows)]
    #[test]
    fn rejects_unknown_scripts_before_execution() {
        use std::path::Path;
        assert!(check(Path::new(r"\\example.invalid\share\voice-local.ps1")).is_err());
        assert!(check(Path::new("voice-local.ps1")).is_err());
        assert!(check(&Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml")).is_err());
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "Host-only signed helper test with one second of zero-valued input, no microphone."]
    fn signed_helper_rejects_silence() {
        use std::{path::Path, sync::atomic::AtomicU8};
        let helper = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../tools/voice-local.ps1")
            .canonicalize()
            .unwrap();
        let verified = check(&helper).unwrap();
        let signal = AtomicU8::new(crate::RELEASED);
        assert_eq!(
            transcribe(verified, &signal, vec![0; audio::RATE]),
            Err(audio::EMPTY)
        );
    }
}
