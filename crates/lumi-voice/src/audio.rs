// SPDX-License-Identifier: MIT OR Apache-2.0
//! PCM conversion and endpoint detection. Frame boundaries are independent of
//! the Windows capture packet size.

use crate::Result;

pub const RATE: usize = 16_000;
pub const SECONDS: usize = 30;
const LIMIT: usize = RATE * SECONDS;
const FRAME: usize = RATE / 50; // 20 ms
const ATTACK: usize = 6;
const TAIL: usize = 55;
const WAIT: usize = 350;
pub const EMPTY: &str = "没听清，请按住按钮再说一次";

#[derive(Default)]
pub struct Utterance {
    pcm: Vec<i16>,
    checked: usize,
    floor: f32,
    quiet_reference: f32,
    stable_frames: usize,
    voiced: usize,
    silent: usize,
    heard: bool,
}

impl Utterance {
    /// The callback receives normalized display levels. True ends this turn.
    pub fn push(&mut self, samples: &[i16], mut meter: impl FnMut(f32)) -> Result<bool> {
        let n = samples.len().min(LIMIT - self.pcm.len());
        self.pcm.extend_from_slice(&samples[..n]);
        while self.checked + FRAME <= self.pcm.len() {
            let block = &self.pcm[self.checked..self.checked + FRAME];
            self.checked += FRAME;
            let mean = block.iter().map(|&s| s as f32).sum::<f32>() / FRAME as f32;
            let power = block
                .iter()
                .map(|&s| (s as f32 - mean).powi(2))
                .sum::<f32>();
            let rms = (power / FRAME as f32).sqrt() / 32768.;
            meter((rms * 8.).min(1.));
            // A steady, low-level fan can start above the initial gate. Test
            // stability relative to a fixed reference, not the preceding frame,
            // so a gradually fading word still counts as speech.
            if (rms - self.quiet_reference).abs() > self.quiet_reference * 0.08 {
                self.quiet_reference = rms;
                self.stable_frames = 1;
            } else {
                self.stable_frames += 1;
            }
            let steady_hum = rms <= 0.018 && self.stable_frames >= ATTACK;
            let gate = (self.floor * 2.5).max(0.006);
            if rms > gate && !steady_hum {
                self.voiced += 1;
                self.silent = 0;
                self.heard |= self.voiced >= ATTACK;
            } else {
                self.floor = (self.floor * 0.9 + rms * 0.1).min(0.012);
                self.silent += 1;
                self.voiced = self.voiced.saturating_sub(1);
            }
            if self.heard && self.silent >= TAIL {
                self.pcm.truncate(self.checked);
                return Ok(true);
            }
            if !self.heard && self.checked >= WAIT * FRAME {
                return Err(EMPTY);
            }
        }
        Ok(self.pcm.len() == LIMIT)
    }

    pub fn finish(self) -> Result<Vec<i16>> {
        self.heard.then_some(self.pcm).ok_or(EMPTY)
    }
}

/// Matches the fixed 44-byte RIFF header accepted by the signed Lumi helper.
pub fn wave(samples: &[i16]) -> Result<Vec<u8>> {
    if samples.is_empty() || samples.len() > LIMIT {
        return Err("录音长度不符合要求");
    }
    let bytes = samples.len() as u32 * 2;
    let mut out = Vec::with_capacity(44 + bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + bytes).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&(RATE as u32).to_le_bytes());
    out.extend_from_slice(&(2 * RATE as u32).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&bytes.to_le_bytes());
    for &sample in samples {
        out.extend_from_slice(&sample.to_le_bytes());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn artificial(samples: usize) -> Vec<i16> {
        (0..samples)
            .map(|i| if i % 32 < 16 { 2400 } else { -2400 })
            .collect()
    }

    #[test]
    fn detects_a_pause_across_uneven_packet_sizes() {
        let mut clip = Utterance::default();
        let mut frames = 0;
        for packet in artificial(FRAME * ATTACK).chunks(173) {
            assert_eq!(
                clip.push(packet, |x| {
                    assert!(x > 0.1 && x <= 1.);
                    frames += 1;
                }),
                Ok(false)
            );
        }
        assert_eq!(frames, ATTACK);
        assert_eq!(clip.push(&vec![0; TAIL * FRAME - 1], |_| {}), Ok(false));
        assert_eq!(clip.push(&[0; 90], |_| {}), Ok(true));
        assert_eq!(clip.finish().unwrap().len(), (ATTACK + TAIL) * FRAME);
    }

    #[test]
    fn steady_low_hum_is_not_a_word_and_does_not_keep_the_mic_open() {
        let mut clip = Utterance::default();
        let hum: Vec<_> = artificial(FRAME * 80).into_iter().map(|s| s / 6).collect();
        assert!(!clip.push(&hum, |_| {}).unwrap());
        assert!(!clip.heard);
        assert!(!clip.push(&artificial(FRAME * ATTACK), |_| {}).unwrap());
        assert!(clip.push(&hum, |_| {}).unwrap());
        assert!(clip.finish().is_ok());
    }

    #[test]
    fn short_pause_does_not_cut_off_a_second_word() {
        let mut clip = Utterance::default();
        for _ in 0..2 {
            assert!(!clip.push(&artificial(FRAME * ATTACK), |_| {}).unwrap());
            assert!(!clip.push(&vec![0; 20 * FRAME], |_| {}).unwrap());
        }
        assert!(clip.finish().is_ok());
    }

    #[test]
    fn rejects_clicks_dc_offset_and_empty_input() {
        let mut clip = Utterance::default();
        assert_eq!(Utterance::default().finish(), Err(EMPTY));
        assert!(!clip.push(&artificial(FRAME), |_| {}).unwrap());
        assert_eq!(
            clip.push(&vec![9000; WAIT * FRAME], |x| assert_eq!(x, 0.)),
            Err(EMPTY)
        );
        assert_eq!(clip.finish(), Err(EMPTY));
    }

    #[test]
    fn never_exceeds_the_assistants_thirty_second_limit() {
        let mut clip = Utterance::default();
        assert!(clip.push(&artificial(LIMIT + 49), |_| {}).unwrap());
        let pcm = clip.finish().unwrap();
        assert_eq!(pcm.len(), LIMIT);
        assert_eq!(wave(&pcm).unwrap().len(), 960_044);
        assert!(wave(&vec![0; LIMIT + 1]).is_err());
        assert!(wave(&[]).is_err());
    }

    #[test]
    fn produces_exact_pcm16_mono_wave_bytes() {
        let out = wave(&[-1, 0, 0x1234]).unwrap();
        assert_eq!(out, b"RIFF\x2a\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data\x06\0\0\0\xff\xff\0\0\x34\x12");
    }
}
