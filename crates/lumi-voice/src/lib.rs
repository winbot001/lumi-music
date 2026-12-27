// SPDX-License-Identifier: MIT OR Apache-2.0
//! Local push-to-talk. No device, process or worker is started by construction.
//! Call `poll` on the UI timer. Only `confirm` consumes the pending transcript.

#[cfg(any(windows, test))]
mod audio;
#[cfg(any(windows, test))]
mod helper;
#[cfg(windows)]
mod native;

use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicU8, Ordering},
        mpsc::{self, Receiver, Sender, TryRecvError},
        Arc,
    },
    thread::{self, JoinHandle},
};

type Result<T> = std::result::Result<T, &'static str>;
const HELD: u8 = 0;
const RELEASED: u8 = 1;
const CANCELLED: u8 = 2;
const WORKER_ERROR: &str = "语音任务中断，请重试";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Phase {
    #[default]
    Idle,
    Listening,
    Transcribing,
    Preview,
    Speaking,
}

enum Event {
    Level(f32),
    Transcribing,
    Finished(Result<Option<String>>),
}

struct Session {
    signal: Arc<AtomicU8>,
    events: Receiver<Event>,
}

/// Owned by the UI thread. Each request has a separate result channel so a
/// cancelled worker can never write a late transcript into another session.
pub struct Voice {
    helper: PathBuf,
    phase: Phase,
    preview: Option<String>,
    error: Option<&'static str>,
    level: f32,
    session: Option<Session>,
    worker: Option<JoinHandle<()>>,
}

impl Voice {
    pub fn new(helper: impl Into<PathBuf>) -> Self {
        Self {
            helper: helper.into(),
            phase: Phase::Idle,
            preview: None,
            error: None,
            level: 0.0,
            session: None,
            worker: None,
        }
    }

    pub fn phase(&self) -> Phase {
        self.phase
    }

    pub fn preview(&self) -> Option<&str> {
        self.preview.as_deref()
    }

    pub fn error(&self) -> Option<&str> {
        self.error
    }

    pub fn level(&self) -> f32 {
        self.level
    }

    /// Start only on an explicit press. An existing preview requires a decision.
    pub fn press(&mut self) {
        if self.phase != Phase::Idle {
            return;
        }
        let helper = self.helper.clone();
        self.start(Phase::Listening, move |signal, events| {
            #[cfg(windows)]
            {
                let verified = helper::check(&helper)?;
                let pcm = native::capture(signal, events)?;
                if cancelled(signal) {
                    return Ok(None);
                }
                let _ = events.send(Event::Transcribing);
                helper::transcribe(verified, signal, pcm).map(Some)
            }
            #[cfg(not(windows))]
            {
                let _ = (signal, events, helper);
                Err("此平台无 Windows 本地语音")
            }
        });
    }

    /// Finish a recording without cancelling a transcription already in progress.
    pub fn release(&mut self) {
        if self.phase == Phase::Listening {
            if let Some(session) = &self.session {
                session.signal.store(RELEASED, Ordering::Release);
            }
            self.phase = Phase::Transcribing;
            self.level = 0.0;
        }
    }

    /// Discard any preview and abort a recording, recognition or read-aloud.
    pub fn cancel(&mut self) {
        self.preview = None;
        self.error = None;
        self.finish();
    }

    pub fn confirm(&mut self) -> Option<String> {
        if self.phase != Phase::Preview {
            return None;
        }
        self.error = None;
        self.phase = Phase::Idle;
        self.preview.take()
    }

    /// Read plain text only on request. Do not consume a pending transcript.
    pub fn speak(&mut self, text: &str) {
        if !matches!(self.phase, Phase::Idle | Phase::Preview) {
            return;
        }
        let text = text.trim();
        if text.is_empty() || text.contains('\0') || text.chars().count() > 500 {
            self.error = Some("请提供 1 至 500 字的朗读内容");
            return;
        }
        let text = text.to_owned();
        self.start(Phase::Speaking, move |signal, _| {
            #[cfg(windows)]
            {
                native::speak(signal, &text).map(|()| None)
            }
            #[cfg(not(windows))]
            {
                let _ = (signal, text);
                Err("此平台无 Windows 本地语音")
            }
        });
    }

    /// Stop read-aloud and return to the previous view, including its preview.
    pub fn stop(&mut self) {
        if self.phase == Phase::Speaking {
            self.finish();
        }
    }

    /// Return true if a worker update changed the UI. No blocking waits.
    pub fn poll(&mut self) -> bool {
        let mut changed = false;
        while let Some(session) = &self.session {
            let event = match session.events.try_recv() {
                Ok(e) => e,
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => Event::Finished(Err(WORKER_ERROR)),
            };
            match event {
                Event::Level(x) if self.phase == Phase::Listening => self.level = x,
                Event::Level(_) => continue,
                Event::Transcribing => {
                    self.phase = Phase::Transcribing;
                    self.level = 0.0;
                }
                Event::Finished(result) => {
                    match result {
                        Ok(Some(text)) => self.preview = Some(text),
                        Ok(None) => {}
                        Err(message) => self.error = Some(message),
                    }
                    self.finish();
                }
            }
            changed = true;
        }
        changed
    }

    fn finish(&mut self) {
        if let Some(session) = self.session.take() {
            session.signal.store(CANCELLED, Ordering::Release);
        }
        self.level = 0.0;
        self.phase = if self.preview.is_some() {
            Phase::Preview
        } else {
            Phase::Idle
        };
    }

    fn start<F>(&mut self, phase: Phase, job: F)
    where
        F: FnOnce(&AtomicU8, &Sender<Event>) -> Result<Option<String>> + Send + 'static,
    {
        let (tx, events) = mpsc::channel();
        let signal = Arc::new(AtomicU8::new(HELD));
        let control = signal.clone();
        // A replacement may follow cancel immediately. Never let two requests
        // access audio at once or block the window thread during device cleanup.
        let previous = self.worker.take();
        match thread::Builder::new()
            .name("lumi-voice".into())
            .spawn(move || {
                if let Some(previous) = previous {
                    let _ = previous.join();
                }
                if !cancelled(&control) {
                    let result = job(&control, &tx);
                    let _ = tx.send(Event::Finished(result));
                }
            }) {
            Ok(worker) => {
                self.worker = Some(worker);
                self.error = None;
                self.phase = phase;
                self.session = Some(Session { signal, events });
            }
            Err(_) => self.error = Some(WORKER_ERROR),
        }
    }
}

impl Drop for Voice {
    fn drop(&mut self) {
        self.cancel();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

fn cancelled(signal: &AtomicU8) -> bool {
    signal.load(Ordering::Acquire) == CANCELLED
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn drain(voice: &mut Voice) {
        if let Some(worker) = voice.worker.take() {
            worker.join().unwrap();
        }
        assert!(voice.poll());
        assert!(!voice.poll());
    }

    #[test]
    fn construction_and_stray_actions_never_start_a_worker() {
        let mut voice = Voice::new("unused");
        voice.release();
        voice.stop();
        voice.speak("");
        voice.speak("a\0b");
        voice.speak(&"字".repeat(501));
        assert!(voice.error().is_some());
        voice.cancel();
        assert!(voice.worker.is_none());
        assert_eq!(voice.confirm(), None);
        assert_eq!(voice.phase(), Phase::Idle);
        assert!(voice.error().is_none());
    }

    #[test]
    fn release_and_confirm_have_distinct_effects() {
        let mut voice = Voice::new("unused");
        let (ready, wait) = mpsc::channel();
        let (resume, go) = mpsc::channel();
        voice.start(Phase::Listening, move |signal, tx| {
            tx.send(Event::Level(0.5)).unwrap();
            ready.send(()).unwrap();
            go.recv_timeout(Duration::from_secs(5)).unwrap();
            assert_eq!(signal.load(Ordering::Acquire), RELEASED);
            Ok(Some("下一首".into()))
        });
        wait.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(voice.poll());
        assert_eq!(voice.level(), 0.5);
        assert!(voice.confirm().is_none());
        voice.release();
        assert_eq!(voice.phase(), Phase::Transcribing);
        assert_eq!(voice.level(), 0.);
        resume.send(()).unwrap();
        drain(&mut voice);
        assert_eq!(voice.phase(), Phase::Preview);
        assert_eq!(voice.preview(), Some("下一首"));
        assert_eq!(voice.confirm().as_deref(), Some("下一首"));
        assert_eq!(voice.confirm(), None);
        assert_eq!(voice.phase(), Phase::Idle);
    }

    #[test]
    fn cancel_isolates_late_results_from_a_new_turn() {
        let mut voice = Voice::new("unused");
        let (ready, wait) = mpsc::channel();
        let (resume, go) = mpsc::channel();
        voice.start(Phase::Listening, move |signal, tx| {
            tx.send(Event::Transcribing).unwrap();
            ready.send(()).unwrap();
            go.recv_timeout(Duration::from_secs(5)).unwrap();
            assert!(cancelled(signal));
            Ok(Some("过期内容".into()))
        });
        wait.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(voice.poll());
        assert_eq!(voice.phase(), Phase::Transcribing);
        voice.cancel();
        assert_eq!(voice.phase(), Phase::Idle);
        resume.send(()).unwrap();
        voice.start(Phase::Listening, |_, _| Err("没听清"));
        drain(&mut voice);
        assert!(voice.preview().is_none());
        assert_eq!(voice.error(), Some("没听清"));
    }

    #[test]
    fn stopping_a_preview_read_does_not_confirm_or_lose_the_draft() {
        let mut voice = Voice::new("unused");
        voice.start(Phase::Listening, |_, _| Ok(Some("上一首".into())));
        drain(&mut voice);
        voice.start(Phase::Speaking, |_, _| Ok(None));
        assert!(voice.confirm().is_none());
        voice.stop();
        assert_eq!(voice.phase(), Phase::Preview);
        assert_eq!(voice.preview(), Some("上一首"));
        voice.cancel();
        assert_eq!(voice.preview(), None);
        assert!(voice.confirm().is_none());
    }
}
