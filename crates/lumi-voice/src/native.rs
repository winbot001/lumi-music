// SPDX-License-Identifier: MIT OR Apache-2.0
//! Windows-only audio. All COM objects stay on the calling worker thread.

use crate::{audio, cancelled, Event, Result, HELD};
use std::{
    ptr,
    sync::{
        atomic::{AtomicU8, Ordering},
        mpsc::Sender,
    },
    thread,
    time::{Duration, Instant},
};
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Media::{Audio::*, Speech::*},
        System::Com::*,
    },
};

const MIC: &str = "无法访问麦克风，请检查默认输入设备和 Windows 麦克风权限";
const READ: &str = "无法朗读，请检查 Windows 中文桌面语音和输出设备";
const TICK: Duration = Duration::from_millis(10);

struct Apartment;

impl Apartment {
    fn enter() -> Result<Self> {
        // SAFETY: called once on a dedicated worker. Both successful HRESULTs
        // require a matching CoUninitialize after all COM objects are released.
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok() }
            .map(|_| Self)
            .map_err(|_| "无法初始化 Windows 本地语音")
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

struct Running(IAudioClient);
impl Drop for Running {
    fn drop(&mut self) {
        // Also runs on device errors and cancellation, before recognition.
        unsafe {
            let _ = self.0.Stop();
        }
    }
}

pub fn capture(signal: &AtomicU8, events: &Sender<Event>) -> Result<Vec<i16>> {
    if signal.load(Ordering::Acquire) != HELD {
        return Err(audio::EMPTY);
    }
    let _com = Apartment::enter()?;
    let format = WAVEFORMATEX {
        wFormatTag: WAVE_FORMAT_PCM as u16,
        nChannels: 1,
        nSamplesPerSec: audio::RATE as u32,
        nAvgBytesPerSec: 2 * audio::RATE as u32,
        nBlockAlign: 2,
        wBitsPerSample: 16,
        cbSize: 0,
    };
    let mut clip = audio::Utterance::default();
    // SAFETY: local COM apartment, shared input only. The audio engine handles
    // conversion to mono PCM16. Never enable loopback or system audio capture.
    let (_running, stream) = unsafe {
        let devices: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER).map_err(|_| MIC)?;
        let device = devices
            .GetDefaultAudioEndpoint(eCapture, eConsole)
            .map_err(|_| MIC)?;
        let client: IAudioClient = device.Activate(CLSCTX_ALL, None).map_err(|_| MIC)?;
        client
            .Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                2_000_000,
                0,
                &format,
                None,
            )
            .map_err(|_| MIC)?;
        let stream: IAudioCaptureClient = client.GetService().map_err(|_| MIC)?;
        if signal.load(Ordering::Acquire) != HELD {
            return Err(audio::EMPTY);
        }
        client.Start().map_err(|_| MIC)?;
        (Running(client), stream)
    };
    let start = Instant::now();
    let mut last_packet = start;
    while signal.load(Ordering::Acquire) == HELD
        && start.elapsed() < Duration::from_secs(audio::SECONDS as u64)
    {
        // SAFETY: WASAPI owns packet bytes until the corresponding release
        // on this thread. Copy at most one packet and never retain its pointer.
        let packet = unsafe {
            if stream.GetNextPacketSize().map_err(|_| MIC)? == 0 {
                if last_packet.elapsed() > Duration::from_secs(2) {
                    return Err(MIC);
                }
                thread::sleep(TICK);
                continue;
            }
            let (mut data, mut frames, mut flags) = (ptr::null_mut(), 0, 0);
            stream
                .GetBuffer(&mut data, &mut frames, &mut flags, None, None)
                .map_err(|_| MIC)?;
            if frames == 0 {
                continue;
            }
            let silent = flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0;
            let mut packet = vec![0i16; frames as usize];
            if !silent && !data.is_null() {
                ptr::copy_nonoverlapping(data, packet.as_mut_ptr().cast(), packet.len() * 2);
            }
            stream.ReleaseBuffer(frames).map_err(|_| MIC)?;
            if !silent && data.is_null() {
                return Err(MIC);
            }
            packet
        };
        last_packet = Instant::now();
        if clip.push(&packet, |x| {
            let _ = events.send(Event::Level(x));
        })? {
            break;
        }
    }
    clip.finish()
}

fn mandarin() -> Result<ISpObjectToken> {
    // SAFETY: called within the worker's COM apartment. Limit selection to
    // installed Microsoft desktop Mandarin voices. No network voice fallback.
    unsafe {
        let catalog: ISpObjectTokenCategory =
            CoCreateInstance(&SpObjectTokenCategory, None, CLSCTX_INPROC_SERVER)
                .map_err(|_| READ)?;
        catalog.SetId(SPCAT_VOICES, false).map_err(|_| READ)?;
        let voices = catalog
            .EnumTokens(w!("Language=804;Vendor=Microsoft"), PCWSTR::null())
            .map_err(|_| READ)?;
        voices.Item(0).map_err(|_| "未安装 Windows 中文桌面语音")
    }
}

pub fn speak(signal: &AtomicU8, text: &str) -> Result<()> {
    let _com = Apartment::enter()?;
    let token = mandarin()?;
    let words: Vec<u16> = text.encode_utf16().chain([0]).collect();
    // SAFETY: words is NUL terminated for the full async call. Explicitly
    // disable SAPI XML parsing, so the input cannot reference files or URLs.
    unsafe {
        let voice: ISpVoice =
            CoCreateInstance(&SpVoice, None, CLSCTX_INPROC_SERVER).map_err(|_| READ)?;
        voice.SetVoice(&token).map_err(|_| READ)?;
        if cancelled(signal) {
            return Ok(());
        }
        voice
            .Speak(
                PCWSTR(words.as_ptr()),
                (SPF_IS_NOT_XML.0 | SPF_ASYNC.0) as u32,
                None,
            )
            .map_err(|_| READ)?;
        let start = Instant::now();
        while !cancelled(signal) && start.elapsed() < Duration::from_secs(180) {
            let mut status = SPVOICESTATUS::default();
            voice
                .GetStatus(&mut status, ptr::null_mut())
                .map_err(|_| READ)?;
            if status.dwRunningState == SPRS_DONE.0 as u32 {
                return status.hrLastResult.ok().map_err(|_| READ);
            }
            thread::sleep(TICK);
        }
        voice
            .Speak(PCWSTR::null(), SPF_PURGEBEFORESPEAK.0 as u32, None)
            .map_err(|_| READ)?;
        if cancelled(signal) {
            Ok(())
        } else {
            Err("朗读超时")
        }
    }
}

#[cfg(test)]
#[test]
#[ignore = "Host-only inventory test. Resolves a Chinese token without creating an output voice."]
fn installed_mandarin_token() {
    let _com = Apartment::enter().unwrap();
    let _token = mandarin().unwrap();
}
