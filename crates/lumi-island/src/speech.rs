// SPDX-License-Identifier: MIT
//! A 3.0 player does not speak the voice protocol. Its local microphone remains
//! available until the player advertises ownership, then stays off for good.
use lumi_core::{suggestion, Action, VoiceFrame, VoicePhase};
use lumi_voice::{Phase, Voice};
use std::{io, path::PathBuf};

#[derive(Clone, Copy)]
pub struct Display<'a> {
    pub phase: Phase,
    pub text: Option<&'a str>,
    pub error: Option<&'a str>,
    pub level: f32,
    pub voice_name: Option<&'a str>,
}

pub enum Gesture {
    Press,
    Release,
    Cancel,
    Confirm,
    Audition,
}

#[derive(Default)]
struct Shared {
    frame: VoiceFrame,
    held: bool,
    awaiting_start: bool,
    // In-flight partial results may still arrive after release or cancellation.
    // A terminal event must not be superseded by a stale microphone snapshot.
    dismissed: bool,
    released: bool,
}

impl Shared {
    fn accept(&mut self, mut next: VoiceFrame) {
        use VoicePhase::*;
        if next.voice_name.is_none() {
            next.voice_name = self.frame.voice_name.take();
        }
        // A queued startup or wake-word idle snapshot can cross a press,
        // even a very short press/release pair. The gesture still owns its
        // release until the host acknowledges it or reports a failure.
        if self.awaiting_start && next.phase == Idle && next.error.trim().is_empty() {
            self.frame.voice_name = next.voice_name;
            return;
        }
        self.awaiting_start = false;
        if (self.dismissed && next.phase != Idle) || (self.released && next.phase == Listening) {
            self.frame.voice_name = next.voice_name;
            return;
        }
        if next.phase == Preview && next.text.trim().is_empty() {
            next.phase = Idle;
            if next.error.trim().is_empty() {
                next.error = "没听清，请再说一次".into();
            }
        }
        if next.phase == Idle {
            self.held = false;
            self.released = false;
            self.dismissed = false;
            next.text.clear();
        }
        self.frame = next;
    }

    fn display(&self) -> Display<'_> {
        let frame = &self.frame;
        let phase = match frame.phase {
            VoicePhase::Idle => Phase::Idle,
            VoicePhase::Listening => Phase::Listening,
            VoicePhase::Transcribing => Phase::Transcribing,
            VoicePhase::Preview => Phase::Preview,
            VoicePhase::Speaking => Phase::Speaking,
        };
        let clean = |s: &str| !s.trim().is_empty();
        Display {
            phase,
            text: clean(&frame.text).then_some(frame.text.as_str()),
            error: clean(&frame.error).then_some(frame.error.as_str()),
            level: if phase == Phase::Listening {
                frame.level.clamp(0., 1.)
            } else {
                0.
            },
            voice_name: frame.voice_name.as_deref().filter(|s| clean(s)),
        }
    }

    fn clear(&mut self) {
        self.dismissed = true;
        self.held = false;
        self.awaiting_start = false;
        self.released = false;
        self.frame = VoiceFrame {
            voice_name: self.frame.voice_name.take(),
            ..Default::default()
        };
    }

    fn gesture(&mut self, event: Gesture) -> Option<Action> {
        use VoicePhase::*;
        let phase = self.frame.phase;
        Some(match event {
            Gesture::Press if phase == Idle && !self.held => {
                self.held = true;
                self.awaiting_start = true;
                self.released = false;
                self.dismissed = false;
                self.frame.error.clear();
                self.frame.phase = Listening;
                Action::VoicePress
            }
            Gesture::Release if self.held => {
                self.held = false;
                // The host can finish early via endpoint detection.
                if phase != Listening {
                    return None;
                }
                self.released = true;
                self.frame.phase = Transcribing;
                Action::VoiceRelease
            }
            // An error shown while idle has no active ticket to cancel.
            Gesture::Cancel if phase == Idle => {
                self.frame.error.clear();
                return None;
            }
            Gesture::Cancel => {
                self.clear();
                Action::VoiceCancel
            }
            Gesture::Confirm if phase == Preview => {
                self.clear();
                Action::VoiceConfirm
            }
            Gesture::Audition if phase == Preview => {
                self.frame.phase = Speaking;
                Action::VoiceSpeak
            }
            Gesture::Audition if phase == Speaking => {
                self.frame.phase = Preview;
                Action::VoiceStop
            }
            _ => return None,
        })
    }
}

enum Backend {
    Legacy(Voice),
    Shared(Shared),
}

pub struct Speech(Backend);
impl Speech {
    pub fn new(helper: PathBuf) -> Self {
        Self(Backend::Legacy(Voice::new(helper)))
    }

    pub fn use_shared(&mut self) {
        if matches!(self.0, Backend::Legacy(_)) {
            // Voice::drop cancels and joins any legacy worker, including one
            // left by an interrupted capture. Do not replay a previous press.
            self.0 = Backend::Shared(Shared::default());
        }
    }

    pub fn accept(&mut self, next: VoiceFrame) {
        self.use_shared();
        if let Backend::Shared(shared) = &mut self.0 {
            shared.accept(next);
        }
    }

    pub fn display(&self) -> Display<'_> {
        match &self.0 {
            Backend::Shared(shared) => shared.display(),
            Backend::Legacy(voice) => Display {
                phase: voice.phase(),
                text: voice.preview(),
                error: voice.error(),
                level: voice.level(),
                voice_name: None,
            },
        }
    }

    pub fn poll(&mut self) -> bool {
        match &mut self.0 {
            Backend::Shared(_) => false,
            Backend::Legacy(voice) => voice.poll(),
        }
    }

    pub fn needs_timer(&self) -> bool {
        matches!(&self.0, Backend::Legacy(voice) if matches!(
            voice.phase(),Phase::Listening | Phase::Speaking | Phase::Transcribing))
    }

    pub fn gesture(
        &mut self,
        event: Gesture,
        send: impl FnOnce(Action, Option<&str>) -> io::Result<()>,
    ) -> io::Result<()> {
        match &mut self.0 {
            Backend::Shared(shared) => {
                if let Some(action) = shared.gesture(event) {
                    send(action, None)?;
                }
            }
            Backend::Legacy(voice) => match event {
                Gesture::Press => voice.press(),
                Gesture::Release => voice.release(),
                Gesture::Cancel => voice.cancel(),
                Gesture::Confirm => {
                    if let Some(s) = voice.confirm() {
                        let (action, _) = suggestion(&s);
                        send(action, (action == Action::Draft).then_some(s.as_str()))?;
                    }
                }
                Gesture::Audition => {
                    if voice.phase() == Phase::Speaking {
                        voice.stop()
                    } else if let Some(s) = voice.preview().map(str::to_owned) {
                        voice.speak(&s)
                    }
                }
            },
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Action::*;
    use Gesture::*;

    fn frame(phase: VoicePhase, text: &str) -> VoiceFrame {
        VoiceFrame {
            phase,
            text: text.to_owned(),
            ..Default::default()
        }
    }
    fn host() -> Speech {
        let mut s = Speech::new(PathBuf::from("unused"));
        s.use_shared();
        assert!(matches!(s.0, Backend::Shared(_)));
        s
    }
    fn input(s: &mut Speech, event: Gesture) -> Option<Action> {
        let mut result = None;
        s.gesture(event, |a, text| {
            assert!(text.is_none(), "shared audio must never echo a transcript");
            result = Some(a);
            Ok(())
        })
        .unwrap();
        result
    }
    #[test]
    fn state_handshake_disables_local_audio_before_first_snapshot() {
        let mut s = host();
        assert_eq!(input(&mut s, Press), Some(VoicePress));
        s.use_shared(); // A second state frame should not reset the press.
        assert_eq!(input(&mut s, Press), None);
        assert!(!s.needs_timer());
        assert!(!s.poll());
        assert_eq!(input(&mut s, Release), Some(VoiceRelease));
        assert_eq!(input(&mut s, Release), None);
        assert_eq!(s.display().phase, Phase::Transcribing);
        s.accept(frame(VoicePhase::Listening, "迟到的识别片段"));
        assert_eq!(s.display().phase, Phase::Transcribing);
        assert_eq!(input(&mut s, Confirm), None);
        assert_eq!(input(&mut s, Audition), None);
    }
    #[test]
    fn wake_to_manual_capture_does_not_lose_the_physical_release() {
        let mut s = host();
        assert_eq!(input(&mut s, Press), Some(VoicePress));
        s.accept(frame(VoicePhase::Idle, ""));
        s.accept(frame(VoicePhase::Listening, ""));
        assert_eq!(input(&mut s, Release), Some(VoiceRelease));
        assert_eq!(s.display().phase, Phase::Transcribing);
        let mut s = host();
        input(&mut s, Press);
        input(&mut s, Release);
        s.accept(frame(VoicePhase::Idle, ""));
        s.accept(frame(VoicePhase::Listening, ""));
        assert_eq!(s.display().phase, Phase::Transcribing);
        assert_eq!(input(&mut s, Cancel), Some(VoiceCancel));
    }
    #[test]
    fn rejected_press_can_be_dismissed_without_a_host_session() {
        let mut s = host();
        input(&mut s, Press);
        s.accept(VoiceFrame {
            error: "设备繁忙".into(),
            ..VoiceFrame::default()
        });
        assert_eq!(input(&mut s, Release), None);
        assert_eq!(s.display().error, Some("设备繁忙"));
        assert_eq!(input(&mut s, Cancel), None);
        s.accept(frame(VoicePhase::Listening, "唤醒"));
        assert_eq!(s.display().phase, Phase::Listening);
    }
    #[test]
    fn receipt_of_a_voice_snapshot_also_hands_off_permanently() {
        let mut s = Speech::new(PathBuf::from("unused"));
        assert!(matches!(s.0, Backend::Legacy(_)));
        s.accept(VoiceFrame {
            voice_name: Some("共同音色".into()),
            ..Default::default()
        });
        assert!(matches!(s.0, Backend::Shared(_)));
        s.accept(VoiceFrame {
            level: 2.1,
            ..frame(VoicePhase::Listening, "我想听")
        });
        assert_eq!(s.display().text, Some("我想听"));
        assert_eq!(s.display().level, 1.);
        assert_eq!(s.display().voice_name, Some("共同音色"));
        assert_eq!(input(&mut s, Release), None); // wake-word session
        s.accept(frame(VoicePhase::Transcribing, "我想听音乐"));
        assert_eq!(s.display().text, Some("我想听音乐"));
        assert_eq!(s.display().level, 0.);
        assert_eq!(input(&mut s, Cancel), Some(VoiceCancel));
    }
    #[test]
    fn capture_loss_and_fold_do_not_cancel_twice_or_revive_transcript() {
        let mut s = host();
        assert_eq!(input(&mut s, Press), Some(VoicePress));
        s.accept(frame(VoicePhase::Listening, "开"));
        assert_eq!(input(&mut s, Cancel), Some(VoiceCancel));
        assert_eq!(input(&mut s, Release), None);
        assert_eq!(input(&mut s, Cancel), None);
        s.accept(frame(VoicePhase::Preview, "打开主窗口"));
        assert_eq!(s.display().phase, Phase::Idle);
        assert!(s.display().text.is_none());
        assert_eq!(input(&mut s, Confirm), None);
        s.accept(frame(VoicePhase::Idle, "残余片段"));
        assert!(s.display().text.is_none());
        assert_eq!(input(&mut s, Press), Some(VoicePress));
    }
    #[test]
    fn automatic_endpoint_before_release_does_not_resubmit() {
        let mut s = host();
        input(&mut s, Press);
        s.accept(frame(VoicePhase::Preview, "开始专注"));
        assert_eq!(input(&mut s, Release), None);
        assert_eq!(s.display().phase, Phase::Preview);
        assert_eq!(input(&mut s, Press), None);
        assert_eq!(input(&mut s, Confirm), Some(VoiceConfirm));
        assert_eq!(input(&mut s, Confirm), None);
        assert_eq!(s.display().text, None);
    }
    #[test]
    fn audition_uses_host_voice_and_retains_preview_on_stop_or_failure() {
        let mut s = host();
        s.accept(frame(VoicePhase::Preview, "这是待确认的草稿"));
        assert_eq!(input(&mut s, Audition), Some(VoiceSpeak));
        assert_eq!(input(&mut s, Confirm), None);
        assert_eq!(input(&mut s, Audition), Some(VoiceStop));
        assert_eq!(s.display().text, Some("这是待确认的草稿"));
        s.accept(VoiceFrame {
            error: "本机音色不可用".into(),
            ..frame(VoicePhase::Preview, "这是待确认的草稿")
        });
        assert_eq!(s.display().error, Some("本机音色不可用"));
        assert_eq!(input(&mut s, Confirm), Some(VoiceConfirm));
        assert_eq!(input(&mut s, Confirm), None);
    }
    #[test]
    fn empty_preview_never_allows_confirmation() {
        let mut s = host();
        s.accept(frame(VoicePhase::Preview, "  "));
        assert_eq!(s.display().phase, Phase::Idle);
        assert!(s.display().error.is_some());
        assert_eq!(input(&mut s, Confirm), None);
        assert_eq!(input(&mut s, Cancel), None);
        assert!(s.display().error.is_none());
    }
}
