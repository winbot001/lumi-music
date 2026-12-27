// SPDX-License-Identifier: MIT
//! Real JSONL round trip through a hidden HWND. No input devices or microphones.
#![cfg(windows)]
use std::{
    io::{BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

#[test]
#[ignore = "requires an interactive Windows session with DWM"]
fn hidden_island_shares_voice_and_never_sends_an_unprompted_command() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_lumi-island"))
        .args(["--stdio", "--probe"])
        .creation_flags(0x0800_0000)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let stdout = child.stdout.take().unwrap();
    let mut input = child.stdin.take().unwrap();
    let (tx, rx) = mpsc::channel();
    let output = thread::spawn(move || {
        for item in BufReader::new(stdout).lines() {
            if tx.send(item.unwrap()).is_err() {
                break;
            }
        }
    });
    writeln!(
        input,
        "{}",
        r#"{"type":"state","title":"本地测试","sharedVoice":true}"#
    )
    .unwrap();
    let first = rx.recv_timeout(Duration::from_secs(8));
    if first.is_err() {
        let _ = child.kill();
        let _ = child.wait();
        panic!("No handshake");
    }
    let mut command = Vec::new();
    lumi_core::send(&mut command, lumi_core::Action::Ready, None).unwrap();
    assert_eq!(
        first.unwrap(),
        String::from_utf8(command).unwrap().trim_end()
    );
    for line in [
        r#"{"type":"voice","phase":"idle","voiceName":"本地中文"}"#,
        r#"{"type":"voice","phase":"listening","level":0.2,"text":"专"}"#,
        r#"{"type":"levels","bands":[0.6,0.3,0.8,0.3,0.2]}"#,
        r#"{"type":"voice","phase":"transcribing","text":"专注"}"#,
        r#"{"type":"voice","phase":"preview","text":"开始专注"}"#,
        r#"{"type":"voice","phase":"speaking","text":"开始专注"}"#,
        r#"{"type":"voice","phase":"idle"}"#,
        r#"{"type":"shutdown"}"#,
    ] {
        writeln!(input, "{line}").unwrap();
        thread::sleep(Duration::from_millis(35));
    }
    drop(input);
    let deadline = Instant::now() + Duration::from_secs(3);
    let exit = loop {
        if let Some(code) = child.try_wait().unwrap() {
            break code;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            panic!("Shutdown timed out")
        }
        thread::sleep(Duration::from_millis(10));
    };
    output.join().unwrap();
    assert!(exit.success());
    assert!(rx.try_iter().next().is_none());
}
