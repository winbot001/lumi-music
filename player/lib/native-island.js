'use strict';

// SPDX-License-Identifier: MIT
// A local, line-delimited protocol. No URLs, renderer IPC names, or arbitrary
// object properties from the child are forwarded into the application.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { cleanText, LYRIC_LIMITS } = require('./overlay');

const ACTIONS = new Set([
  'ready', 'toggle', 'prev', 'next', 'like', 'open', 'lyrics', 'focus', 'hide', 'draft',
  'pause', 'resume', 'focus-start', 'focus-pause', 'focus-resume',
  'voice-press','voice-release','voice-cancel','voice-speak','voice-stop','voice-confirm',
]);
const PHASES = new Set(['idle', 'focusing', 'paused', 'breaking', 'completed']);
const MAX_LINE = 8192;
const clamp = (n, max) => Number.isFinite(n) ? Math.min(max, Math.max(0, n)) : 0;
const clean = (s, n) => typeof s === 'string'
  ? s.slice(0, n).replace(/[\x00-\x1f\x7f]/g, ' ').trim().replace(/[\ud800-\udbff]$/, '') : '';

function readCommand(line) {
  if (!line || line.length > MAX_LINE) return null;
  let cmd;
  try { cmd = JSON.parse(line); } catch { return null; }
  if (cmd?.type !== 'command' || !ACTIONS.has(cmd.action)) return null;
  if (cmd.action !== 'draft') return Object.keys(cmd).length === 2 ? { action: cmd.action } : null;
  if (Object.keys(cmd).length !== 3 || typeof cmd.text !== 'string' || cmd.text.length > 1000) return null;
  const text = clean(cmd.text, 1000);
  return text ? { action: 'draft', text } : null;
}

// Consume UTF-8 streams after setEncoding('utf8') has joined split code points.
// On an overlong record discard all fragments until the next newline.
function commandReader(onCommand) {
  let partial = '', discard = false;
  return chunk => {
    const lines = chunk.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!discard && partial.length + lines[i].length > MAX_LINE) discard = true;
      if (!discard) partial += lines[i];
      if (i === lines.length - 1) break;
      const cmd = discard ? null : readCommand(partial);
      partial = '';
      discard = false;
      if (cmd) onCommand(cmd);
    }
  };
}

function localArtwork(profile, cover) {
  const name = typeof cover === 'string' && /^lumi:\/\/cover\/(cover-[a-f0-9]{16}\.(?:jpg|png))$/.exec(cover)?.[1];
  if (!name || !profile) return '';
  try {
    const dir = path.join(fs.realpathSync.native(profile), 'covers');
    const file = path.join(dir, name);
    if (!path.isAbsolute(file) || file.startsWith('\\\\') || file.length > 1024) return '';
    if (fs.lstatSync(dir).isSymbolicLink() || fs.realpathSync.native(file) !== file) return '';
    const info = fs.lstatSync(file);
    return info.isFile() && info.nlink === 1 && info.size > 0 && info.size <= 16 * 1024 * 1024 ? file : '';
  } catch { return ''; }
}

function sanitizeBands(bands) {
  if (!Array.isArray(bands) || bands.length !== 5) return [0, 0, 0, 0, 0];
  return Array.from(bands, x => Math.round(clamp(x, 1) * 1000) / 1000);
}

function stateFrame({ player = {}, lyrics, focus, profile, bands }) {
  const hasTrack = player.hasTrack === true;
  const playing = hasTrack && player.playing === true;
  const duration = hasTrack ? clamp(player.duration, 864000) : 0;
  const title = hasTrack ? clean(player.title, 160) : '';
  const artist = hasTrack ? clean(player.artist, 120) : '';
  // The renderer can publish lyrics just before the track change arrives.
  const sameTrack = hasTrack && lyrics && lyrics.title === cleanText(title, LYRIC_LIMITS.title) &&
    lyrics.artist === cleanText(artist, LYRIC_LIMITS.artist);
  return {
    type: 'state', version: 1, title, artist, playing, hasTrack,
    position: hasTrack ? clamp(player.position, duration || 864000) : 0,
    duration, art: hasTrack ? localArtwork(profile, player.cover) : '',
    lyric: sameTrack ? clean(lyrics.line, 256) : '',
    nextLyric: sameTrack ? clean(lyrics.nextLine, 256) : '',
    focusPhase: PHASES.has(focus?.phase) ? focus.phase : 'idle',
    focusLeft: Math.ceil(clamp(focus?.remainingMs, 86400000) / 1000),
    liked: hasTrack && player.liked === true,
    bands: sanitizeBands(playing ? bands : null),
  };
}

function childEnvironment(env) {
  const names = new Set(['SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'TEMP', 'TMP', 'PATH', 'PATHEXT',
    'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)',
    'COMMONPROGRAMFILES', 'COMSPEC', 'PROCESSOR_ARCHITECTURE']);
  return Object.fromEntries(Object.entries(env).filter(([key]) => names.has(key.toUpperCase())));
}

class NativeIsland {
  constructor({ executable, snapshot, onStatus, onCommand, launch = spawn, probe = false }) {
    this.executable = executable;
    this.snapshot = snapshot;
    this.onStatus = onStatus;
    this.onCommand = onCommand;
    this.launch = launch;
    this.probe = probe;
    this.child = null;
    this.state = executable && fs.existsSync(executable) ? 'off' : 'unavailable';
  }

  status() {
    return { state: this.state, visible: this.state === 'active' || this.state === 'starting' };
  }

  change(state) {
    this.state = state;
    this.onStatus(this.status());
  }

  start() {
    if (this.child || this.state === 'unavailable') return;
    let child;
    try {
      child = this.launch(this.executable, this.probe ? ['--stdio', '--probe'] : ['--stdio'], {
        cwd: path.dirname(this.executable), shell: false, windowsHide: true,
        env: childEnvironment(process.env), stdio: ['pipe', 'pipe', 'ignore'],
      });
    } catch { this.change('failed'); return; }
    this.child = child;
    this.bands = sanitizeBands(null);
    this.backedUp = false;
    this.pending = false;
    this.pendingVoice = null;
    const fail = () => {
      if (child === this.child) this.stop('failed');
    };
    child.once('error', fail);
    child.once('close', fail);
    child.stdin.on('error', fail);
    child.stdout.on('error', fail);
    child.stdin.on('drain', () => {
      if (this.child !== child) return;
      this.backedUp = false;
      if (this.pending) this.sync();
      if (this.pendingVoice) this.voice(this.pendingVoice);
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', commandReader(cmd => {
      if (child !== this.child) return;
      if (cmd.action === 'ready') {
        if (this.state !== 'starting') return;
        clearTimeout(this.timer);
        this.change('active');
        return;
      }
      if (!this.probe && this.state === 'active') this.onCommand(cmd);
    }));
    this.timer = setTimeout(fail, 8000);
    this.change('starting');
    this.sync();
  }

  write(frame) {
    const child = this.child;
    if (!child || this.backedUp) return;
    try { this.backedUp = !child.stdin.write(JSON.stringify(frame) + '\n'); }
    catch { this.stop('failed'); }
  }

  sync() {
    if (!this.child) return;
    this.pending = this.backedUp;
    if (this.pending) return;
    const snap=this.snapshot();
    const frame = stateFrame({ ...snap, bands: this.bands });
    if(snap.sharedVoice)frame.sharedVoice=true;
    if (!frame.playing) this.bands = frame.bands;
    this.write(frame);
  }

  voice(s) {
    if (this.state!=='active') return;
    if (this.backedUp) {this.pendingVoice=s;return;}
    this.pendingVoice=null;
    this.write({type:'voice',phase:s.phase,level:s.level,text:s.text,error:s.error,voiceName:s.voiceName});
  }

  levels(bands) {
    if (this.state !== 'active') return;
    this.bands = sanitizeBands(bands);
    this.write({ type: 'levels', bands: this.bands });
  }

  stop(state = 'off') {
    const child = this.child;
    if (!child) return Promise.resolve(false);
    this.child = null;
    clearTimeout(this.timer);
    this.change(state);
    if (child.exitCode !== null || child.signalCode) return Promise.resolve(false);
    return new Promise(resolve => {
      const timeout = setTimeout(() => {
        try { child.kill(); } catch { /* already exited */ }
        resolve(false);
      }, 1500);
      child.once('close', code => {
        clearTimeout(timeout);
        resolve(code === 0);
      });
      try { child.stdin.end('{"type":"shutdown"}\n'); }
      catch { /* The timeout handles a lost pipe. */ }
    });
  }
}

// Run before the single-instance lock. The probe never opens the real store,
// creates any windows, registers shortcuts or invokes command handlers.
function probeIsland(executable, launch) {
  return new Promise(resolve => {
    const bridge = new NativeIsland({
      executable, launch, probe: true,
      snapshot: () => ({ player: { title: '离线探针', artist: 'Lumi', hasTrack: true } }),
      onStatus: ({ state }) => {
        if (state === 'active') bridge.stop().then(resolve);
        if (state === 'failed') resolve(false);
      },
    });
    if (bridge.state === 'unavailable') resolve(false);
    else bridge.start();
  });
}

module.exports = { NativeIsland, probeIsland, readCommand, commandReader, stateFrame, sanitizeBands, localArtwork };
