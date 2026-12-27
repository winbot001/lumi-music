'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

// 关闭时只给最后一次保存使用同步 IPC，确保窗口销毁前主进程已经写完。
let unloading = false;
let snapshotSession = 0;
let snapshotSequence = 0;
window.addEventListener('beforeunload', () => {
  unloading = true;
  setTimeout(() => { unloading = false; }, 0);
}, true);

const on = (channel) => (fn) => {
  const handler = (_e, ...args) => fn(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('lumi', {
  info: () => ipcRenderer.invoke('app:info'),

  loadState: async () => {
    const result = await ipcRenderer.invoke('state:load', { versioned: true });
    if (!result?.snapshotSession) return result;
    snapshotSession = result.snapshotSession;
    return result.data;
  },
  saveState: async (patch) => {
    // 设置增量与完整播放器快照独立保存，不能因另一类写入先到而丢失。
    const version = snapshotSession && Array.isArray(patch?.queue)
      ? { session: snapshotSession, sequence: ++snapshotSequence }
      : undefined;
    return unloading
      ? ipcRenderer.sendSync('state:save-sync', patch, version)
      : ipcRenderer.invoke('state:save', patch, version);
  },

  pickFiles: () => ipcRenderer.invoke('library:pick-files'),
  pickFolder: () => ipcRenderer.invoke('library:pick-folder'),
  scan: (paths) => ipcRenderer.invoke('library:scan', paths),
  readMeta: (files) => ipcRenderer.invoke('library:read-meta', files),
  // Electron 32 起 File.path 被移除，拖拽文件必须经 webUtils 取真实路径。
  pathForFile: (file) => {
    try {
      return file ? webUtils.getPathForFile(file) : '';
    } catch {
      return '';
    }
  },

  searchOnline: (payload) => ipcRenderer.invoke('online:search', payload),
  linkedMusicConnect: payload=>ipcRenderer.invoke('linked-music:connect',payload),
  linkedMusicDisconnect: ()=>ipcRenderer.invoke('linked-music:disconnect'),
  linkedMusicStatus: ()=>ipcRenderer.invoke('linked-music:status'),
  probeOnline: () => ipcRenderer.invoke('online:probe'),

  openExternal: (url) => ipcRenderer.invoke('shell:open', url),
  revealFile: (p) => ipcRenderer.invoke('shell:reveal', p),
  readLyrics: (p) => ipcRenderer.invoke('lyrics:read', p),
  // 自动歌词：联网取词（LRCLIB / lyrics.ovh）与大模型生成，主进程统一出网。
  lyricsFetch: (payload) => ipcRenderer.invoke('lyrics:fetch', payload),
  lyricsAiGenerate: (payload) => ipcRenderer.invoke('lyrics:ai-generate', payload),

  minimize: () => ipcRenderer.invoke('win:minimize'),
  close: () => ipcRenderer.invoke('win:close'),
  enterMini: () => ipcRenderer.invoke('win:enter-mini'),
  exitMini: () => ipcRenderer.invoke('win:exit-mini'),
  toggleMax: () => ipcRenderer.invoke('win:toggle-max'),
  toggleCompact: target => ipcRenderer.invoke('win:toggle-compact', target),
  getPinned: () => ipcRenderer.invoke('win:get-pin'),
  setWindowMaterial: (mode) => ipcRenderer.invoke('appearance:set-material', mode),
  togglePin: (force) => ipcRenderer.invoke('win:toggle-pin', force),
  resizeStart: (direction) => ipcRenderer.send('win:resize-start', direction),
  resizeEnd: () => ipcRenderer.send('win:resize-end'),
  dragStart: () => ipcRenderer.send('win:drag-start'),
  dragEnd: () => ipcRenderer.send('win:drag-end'),

  publishState: (state) => ipcRenderer.send('player:state', state),
  publishBeat: (beat) => ipcRenderer.send('player:beat', beat),
  islandStatus: () => ipcRenderer.invoke('island:status'),
  setIslandVisible: (visible) => ipcRenderer.invoke('island:set', visible),
  onIslandStatus: on('island:changed'),
  onIslandDraft: on('island:draft'),
  publishIslandLevels: (bands) => ipcRenderer.send('island:levels', bands),

  petCommand: (cmd) => ipcRenderer.send('pet:command', cmd),
  petOpenPlayer: () => ipcRenderer.send('pet:open-player'),
  petQuit: () => ipcRenderer.send('pet:quit'),
  petContextMenu: () => ipcRenderer.send('pet:context-menu'),
  petInteractive: (on) => ipcRenderer.send('pet:interactive', !!on),
  petDragStart: (start) => ipcRenderer.send('pet:drag-start', start),
  petDragEnd: (result) => ipcRenderer.send('pet:drag-end',result),

  // ---- 包 B：桌面漫步礼让 / 生活化活动 / 安全曲库整理 ----
  // 悬停、拖拽、长按、睡眠时上报 { active, reason }，主进程据此平滑停步。
  petPatrolPause: (payload) => ipcRenderer.send('pet:patrol-pause', payload),
  petActivity: () => ipcRenderer.invoke('pet:get-activity'),
  petSetActivity: (activity, durationMs) =>
    ipcRenderer.invoke('pet:set-activity', { activity, durationMs }),
  libraryTidy: () => ipcRenderer.invoke('library:tidy'),
  onPetActivity: on('pet:activity'),
  onPetMotionEvent: on('pet:motion-event'),
  onPetPatrolState: on('pet:patrol-state'),
  onLibraryTidied: on('library:tidied'),

  onMode: on('app:mode'),
  onHotkey: on('hotkey'),
  // Dedicated Agent request from main, with a minimal reply bound to its ID.
  onAgentPlayerCommand: on('agent:player-command'),
  ackAgentPlayerCommand: (payload) => ipcRenderer.send('agent:player-result', {
    id: typeof payload?.id === 'string' ? payload.id : '',
    ok: payload?.ok === true,
    data: payload?.data && typeof payload.data === 'object' ? payload.data : undefined,
  }),
  onState: on('player:state'),
  onBeat: on('player:beat'),
  onCursor: on('cursor:pos'),
  onDizzy: on('pet:dizzy'),

  // ---- 系统常驻能力（Phase 4）：全局快捷键 / 托盘 / 自启 / 通知 ----
  getSystemStatus: () => ipcRenderer.invoke('system:get-status'),
  updateSystemSettings: (patch) => ipcRenderer.invoke('system:update-settings', patch),
  notify: (payload) => ipcRenderer.invoke('system:notify', payload),
  onSystemStatus: on('system:status'),
  // 主进程广播的桌宠静默状态，Phase 2 / Phase 3 窗口按需接入。
  onPetSettings: on('pet:settings'),

  // ---- 本地最小记忆（Phase 6）：全本地、可查看、可导出、可清空 ----
  memoryGet: () => ipcRenderer.invoke('memory:get'),
  agentMemoryList: () => ipcRenderer.invoke('agent-memory:list'),
  agentMemoryRemember: (text) => ipcRenderer.invoke('agent-memory:remember', text),
  agentMemoryExport: ()=>ipcRenderer.invoke('agent-memory:export'),
  agentMemoryImportPreview: ()=>ipcRenderer.invoke('agent-memory:import-preview'),
  agentMemoryImportConfirm: id=>ipcRenderer.invoke('agent-memory:import-confirm',id),
  agentMemoryImportCancel: ()=>ipcRenderer.invoke('agent-memory:import-cancel'),
  onAgentMemoryTransferClear: on('agent-memory:transfer-clear'),
  agentMemoryEditBegin: payload=>ipcRenderer.invoke('agent-memory:edit-begin',payload),
  agentMemoryEditSave: payload=>ipcRenderer.invoke('agent-memory:edit-save',payload),
  agentMemoryEditCancel: ()=>ipcRenderer.invoke('agent-memory:edit-cancel'),
  onAgentMemoryEditClear: on('agent-memory:edit-clear'),
  agentMemoryForget: (id) => ipcRenderer.invoke('agent-memory:forget', id),
  onAgentMemoryChanged: on('agent-memory:changed'),
  agentOverviewList: () => ipcRenderer.invoke('agent-overview:list'),
  agentOverviewCancel: (payload) => ipcRenderer.invoke('agent-overview:cancel',payload),
  agentOverviewAckWatch: payload=>ipcRenderer.invoke('agent-overview:ack-watch',payload),
  agentOverviewPause: paused=>ipcRenderer.invoke('agent-overview:pause',paused),
  agentOverviewStopAll: ()=>ipcRenderer.invoke('agent-overview:stop-all'),
  onAgentOverviewChanged: on('agent-overview:changed'),
  agentTasksList: () => ipcRenderer.invoke('agent-tasks:list'),
  agentTaskCreate: (payload) => ipcRenderer.invoke('agent-tasks:create', payload),
  agentTaskChange: (payload) => ipcRenderer.invoke('agent-tasks:change', payload),
  onAgentTasksChanged: on('agent-tasks:changed'),
  memoryRecord: (payload) => ipcRenderer.invoke('memory:record', payload),
  memoryExport: () => ipcRenderer.invoke('memory:export'),
  memoryClear: () => ipcRenderer.invoke('memory:clear'),
  onMemoryState: on('memory:state'),

  // ---- 专注 / 番茄钟（Phase 5）----
  focusGet: () => ipcRenderer.invoke('focus:get'),
  // payload: { minutes } / { durationMs } / { break: true, minutes: 5 }
  focusStart: (payload) => ipcRenderer.invoke('focus:start', payload),
  focusPause: () => ipcRenderer.invoke('focus:pause'),
  focusResume: () => ipcRenderer.invoke('focus:resume'),
  focusStop: () => ipcRenderer.invoke('focus:stop'),
  focusUpdateConfig: (patch) => ipcRenderer.invoke('focus:update-config', patch),
  onFocusState: on('focus:state'),

  // ---- Phase 7 · 桌面歌词独立窗（透明置顶 / 点击穿透 / 字号 / 位置）----
  publishLyrics: (payload) => ipcRenderer.send('lyrics:update', payload),
  lyricsGetState: () => ipcRenderer.invoke('lyrics:get-state'),
  lyricsToggle: (force) => ipcRenderer.invoke('lyrics:toggle', force),
  lyricsSetLock: (locked) => ipcRenderer.invoke('lyrics:set-lock', locked),
  lyricsFont: (delta) => ipcRenderer.invoke('lyrics:font', delta),
  lyricsClose: () => ipcRenderer.invoke('lyrics:close'),
  lyricsMove: (pos) => ipcRenderer.send('lyrics:move', pos),
  onLyricsState: on('lyrics:state'),
  onLyricsLine: on('lyrics:line'),
  onLyricsChanged: on('lyrics:changed'),
  onLyricsLock: on('lyrics:lock'),

  // ---- Phase 7 · 桌宠滚轮控音 ----
  petVolumeStep: (payload) => ipcRenderer.send('pet:volume-step', payload),
  onVolumeStep: on('player:volume-step'),
  onSetVolume: on('player:set-volume'),

  // ---- Phase 7 · 锁屏 / 休眠 / 全屏抑制 ----
  presenceGetState: () => ipcRenderer.invoke('presence:get-state'),
  presenceForceRestore: () => ipcRenderer.invoke('presence:force-restore'),
  onPresence: on('pet:presence'),

  // ---- Phase 7 · 本地对话伙伴（可选模型 / 可选语音）----
  voiceStudio: op => ipcRenderer.invoke('studio:control',op),
  onStudioState: on('studio:state'),
  onStudioMic: on('studio:mic'),
  studioInput: msg => ipcRenderer.send('studio:input',msg),
  onStudioAudition: on('studio:audition'),
  studioSpoken: reason => ipcRenderer.send('studio:spoken',reason),
  onStudioSentence: on('studio:sentence'),
  onStudioPcm: on('studio:pcm'),
  studioSynth: data => ipcRenderer.invoke('studio:synth',data),
  voiceStatus: () => ipcRenderer.invoke('voice:status'),
  voiceOutputGetPreference:()=>ipcRenderer.invoke('voice-output:get-preference'),
  voiceOutputSetPreference:name=>ipcRenderer.invoke('voice-output:set-preference',name),
  voiceOutputPreview:()=>ipcRenderer.invoke('voice-output:preview'),
  onVoiceOutputPreviewResult:on('voice-output:preview-result'),
  onPetVoicePreview:on('pet:voice-preview'),
  petVoicePreviewResult:result=>ipcRenderer.send('pet:voice-preview-result',result),
  voiceGetProvider: () => ipcRenderer.invoke('voice:get-provider'),
  voiceUpdateProvider: patch=>ipcRenderer.invoke('voice:update-provider',patch),
  voiceBegin: () => ipcRenderer.invoke('voice:begin'),
  voiceRecording: (id) => ipcRenderer.invoke('voice:recording', id),
  voiceTranscribe: (payload) => ipcRenderer.invoke('voice:transcribe', payload),
  voiceCancel: (id) => ipcRenderer.invoke('voice:cancel', id),
  onVoicePhase: on('voice:phase'),
  eyesList:()=>ipcRenderer.invoke('agent-eyes:list'),
  eyesAuthorize:(id)=>ipcRenderer.invoke('agent-eyes:authorize',id),
  eyesRevoke:()=>ipcRenderer.invoke('agent-eyes:revoke'),
  // Renderer closes/cancels its own preview without echoing a clear event back.
  eyesRelease:token=>ipcRenderer.invoke('agent-eyes:release',token),
  eyesAnalyze:(payload)=>ipcRenderer.invoke('agent-eyes:analyze',payload),
  eyesOcr:payload=>ipcRenderer.invoke('agent-eyes:ocr',payload),
  eyesOcrCopy:token=>ipcRenderer.invoke('agent-eyes:ocr-copy',token),
  eyesOcrAnalysisPrepare:payload=>ipcRenderer.invoke('agent-eyes:ocr-analysis-prepare',payload),
  eyesOcrAnalysisSend:id=>ipcRenderer.invoke('agent-eyes:ocr-analysis-send',id),
  eyesOcrAnalysisCancel:()=>ipcRenderer.invoke('agent-eyes:ocr-analysis-cancel'),
  eyesOcrClear:()=>ipcRenderer.invoke('agent-eyes:ocr-clear'),
  eyesInspect:(id)=>ipcRenderer.invoke('agent-eyes:inspect',id),
  eyesFocus:(id)=>ipcRenderer.invoke('agent-eyes:focus',id),
  eyesSelectTab:(payload)=>ipcRenderer.invoke('agent-eyes:select-tab',payload),
  eyesClearControls:()=>ipcRenderer.invoke('agent-eyes:clear-controls'),
  eyesSetCheckbox:payload=>ipcRenderer.invoke('agent-eyes:set-checkbox',payload),
  onEyesClear:on('agent-eyes:clear'),
  companionAsk: (text,displayText) => ipcRenderer.invoke('companion:ask', text,displayText),
  companionAbort: () => ipcRenderer.invoke('companion:abort'),
  companionClearHistory: () => ipcRenderer.invoke('companion:clear-history'),
  companionSessions:()=>ipcRenderer.invoke('chat-sessions:list'),
  companionSessionNew:()=>ipcRenderer.invoke('chat-sessions:new'),
  companionSessionSelect:id=>ipcRenderer.invoke('chat-sessions:select',id),
  companionSessionPersistence:enabled=>ipcRenderer.invoke('chat-sessions:persistence',enabled),
  companionSessionDelete:id=>ipcRenderer.invoke('chat-sessions:delete',id),
  companionTest: (patch) => ipcRenderer.invoke('companion:test', patch),
  companionCopy: (text) => ipcRenderer.invoke('companion:copy', text),
  companionGetConfig: () => ipcRenderer.invoke('companion:get-config'),
  companionUpdateConfig: (patch) => ipcRenderer.invoke('companion:update-config', patch),
  companionOpenInput: () => ipcRenderer.invoke('companion:open-input'),
  onCompanionOpenInput: on('companion:open-input'),
  // Phase 8：SSE 增量正文 / 桌宠 searching-thinking-done 阶段。
  onCompanionDelta: on('companion:delta'),
  onCompanionPhase: on('companion:phase'),
  onPetCompanionPhase: on('pet:companion-phase'),
  onPetSay: on('pet:say'),
  onPetVoiceStop: on('pet:voice-stop'),
  petVoiceState: status=>ipcRenderer.send('pet:voice-state',status),
  onCompanionVoiceState: on('companion:voice-state'),
  companionStopSpeech: ()=>ipcRenderer.invoke('companion:stop-speech'),
});
