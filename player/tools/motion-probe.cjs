'use strict';
// Included in the temporary QA package only. No renderer IPC endpoints are added.
const fs = require('node:fs'), path = require('node:path');
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
module.exports = async ({app,mainWindow:win,petWindow:pet,createLyricsWindow,getLyrics,userDir,BrowserWindow,qa}) => {
  const dir = userDir(), checks = {}, errors = [];
  const run = (w,code) => w.webContents.executeJavaScript(code);
  const main = s => run(win,s), pup = s => run(pet,s);
  function watch(w) {
    w.webContents.setBackgroundThrottling(false);
    w.webContents.on('console-message',e => {
      if (e.level==='error' || e.level===3) errors.push(e.message.slice(0,230));
    });
  }
  watch(win); watch(pet);
  const shot = async (w,id) => {
    const capture = () => w.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
    await capture();
    w.webContents.invalidate();
    await wait(95);
    const image = await capture();
    fs.writeFileSync(path.join(dir,id+'.png'),image.toPNG());
  };
  const check = (id,ok) => {
    checks[id] = !!ok;
    console.log(ok?'PASS':'FAIL',id);
    fs.writeFileSync(path.join(dir,'checks.json'),JSON.stringify({checks,errors},null,2));
  };
  const guard = setTimeout(()=>app.exit(4),65000);
  try {
    for (let i=0; i<120; i++) {
      if (await main('window.__appReady === true').catch(()=>false)) break;
      await wait(100);
    }
    check('renderer ready', await main('window.__appReady && !!(window.LumiPlayerMotion && window.LumiAgentMotion && window.LumiFocusLyrics)'));
    console.log('visibility',await main('document.visibilityState'),await pup('document.visibilityState'));
    if (process.env.LUMI_MOTION_SILENCE === '1') {
      qa.start();
      for(let i=0;i<90 && qa.status().state==='starting';i++) await wait(100);
      check('hidden native bridge ready',qa.status().state==='active');
      await wait(100);
      check('renderer sees active island switch',await main('islandActive && document.querySelector("#islandSwitch").getAttribute("aria-pressed")==="true"'));
      // Drive the same playTrack → audio → player:state route as the local library.
      const file = path.join(dir,'motion-silence.wav'), n=8000*2*12, w=Buffer.alloc(44+n);
      w.write('RIFF',0); w.writeUInt32LE(36+n,4); w.write('WAVEfmt ',8);
      w.writeUInt32LE(16,16); w.writeUInt16LE(1,20); w.writeUInt16LE(1,22);
      w.writeUInt32LE(8000,24); w.writeUInt32LE(16000,28); w.writeUInt16LE(2,32);
      w.writeUInt16LE(16,34); w.write('data',36); w.writeUInt32LE(n,40);
      fs.writeFileSync(file,w);
      const track={id:'fixture-motion',kind:'local',title:'Motion silence',artist:'',path:file,
        stream:'lumi://file/'+encodeURIComponent(file).replace(/%2F/gi,'/'),duration:12,demoLyrics:['Silent fixture']};
      const start=Date.now();
      await main('(async()=>{const t='+JSON.stringify(track)+';audio.muted=true;audio.volume=0;await playTrack(t,[t],true)})()');
      let detail;
      for (let i=0; i<90; i++) {
        await wait(85);
        detail=await pup('window.lumiPetVideo?.getState()');
        if(detail?.playing) break;
      }
      const audioState=await main('({playing:state.playing,paused:audio.paused,time:audio.currentTime,muted:audio.muted})');
      console.log('elapsed',Date.now()-start,JSON.stringify({audioState,detail}));
      check('actual silent playback',audioState.playing && !audioState.paused && audioState.time>0 && audioState.muted);
      check('automatic dance',detail?.family==='dance' && detail.manual===false && detail.playing);
      check('dance visible and muted',await pup('!!document.querySelector(".pet-stage-fx [data-act=dance]")?.getBoundingClientRect().width && document.getElementById("petActionVideo").muted'));
      for(let i=0;i<40 && qa.samples<2;i++) await wait(60);
      check('FFT sent to live bridge',qa.samples>=2);
      qa.action({action:'pause'});await wait(400);
      check('confirmed pause',await main('audio.paused && !state.playing'));
      qa.action({action:'resume'});await wait(440);
      check('confirmed resume',await main('!audio.paused && state.playing && audio.muted'));
      qa.action({action:'pause'});await wait(400);
      check('pause releases stage',await main('audio.paused && !state.playing') &&
        await pup('!lumiPetVideo.getState() && !document.body.classList.contains("video-action-active") && !document.body.dataset.videoAction'));
      await main('document.querySelector("#companionInput").value="保留原文"');
      win.webContents.send('island:draft','附加语音');
      await wait(180);
      check('draft appends without sending',await main('document.querySelector("#companionInput").value==="保留原文 附加语音"'));
      check('clean child shutdown',await qa.close());
      check('no foreground windows',!win.isVisible()&&!pet.isVisible());
      console.log('errors',errors);
      check('no console errors',!errors.length);
      clearTimeout(guard);
      return app.exit(Object.values(checks).every(Boolean)?0:1);
    }
    await shot(win,'initial');
    await main('LumiAgentMotion.start()');
    await wait(150);
    check('startup',await main('!!document.querySelector(".ma-intro .ma-eyes")'));
    check('startup at 780 ms',await main('(()=>{const title=document.querySelector(".ma-intro"); for(const a of title.getAnimations({subtree:true})){a.pause();a.currentTime=780;}return Number(getComputedStyle(title.querySelector(".ma-shell")).opacity)>.9 && Number(getComputedStyle(title.querySelector("strong")).opacity)>.5;})()'));
    await shot(win,'intro');
    check('skip startup', await main('document.dispatchEvent(new Event("pointerdown")); !document.querySelector(".ma-intro")'));
    await main('openCompanionBar();openCompanionCard();');
    check('voice authorization is not recording',await main('LumiAgentMotion.voice("requesting");document.querySelector("#agentSignal").dataset.state==="idle"'));
    for (const kind of ['idle','listening','thinking','searching','scanning','executing','success','failed']) {
      const s = JSON.stringify(kind);
      check('glyph '+kind,await main('LumiAgentMotion.phase('+s+',{step:2,total:3});!!document.querySelector("#agentSignal .ma-"+'+s+')'));
    }
    check('real icon animation',await main('LumiAgentMotion.phase("searching");document.querySelector(".ma-rotor").getAnimations().length===1'));
    check('OCR precedence',await main('LumiAgentMotion.scan(true);!!document.querySelector("#agentEyesOcr .ma-scanning")'));
    check('resuming search',await main('LumiAgentMotion.scan(false);!!document.querySelector("#agentSignal .ma-searching")'));
    await main('setCompanionCardState({phase:"正在联网搜索…",motion:"searching",phaseLive:true});');
    await main('document.getAnimations().filter(a=>a.effect.getTiming().iterations===1).forEach(a=>a.finish());');
    await wait(210); await shot(win,'assistant');
    check('unconfirmed local plan',await main('(async()=>{await submitCompanionText("计划：音量调到45%；现在音量是多少");return phase7.lastResult?.plan?.state==="awaiting-confirmation" && !document.querySelector("#agentSignal .ma-success")})()'));
    const outcome = await main('(async()=>{await submitCompanionText("确认计划 "+phase7.lastResult?.plan?.id);return [phase7.lastResult?.plan?.state,document.querySelector("#agentSignal").dataset.state]})()');
    console.log('plan result',outcome);
    check('two-step confirmed execution',outcome.join(',')==='completed,success');
    await wait(250);await shot(win,'receipt');
    await main('closeCompanionBar();applyFocusState({phase:"focusing",progress:.62,remainingMs:570000,completedCount:2});');
    check('focus progress',await main('document.querySelector(".lm-dial-progress")?.getAttribute("stroke-dashoffset")==="38.000"'));
    check('focus actual completion event',await main('applyFocusState({phase:"breaking",event:"complete",progress:0,completedCount:3,remainingMs:300000});document.getElementById("btnFocusCapsule").classList.contains("lm-focus-bloom")'));
    await main('state.library=demoLibrary();state.current={...state.library[2],title:"潮汐以北",artist:"Lumi · 动效演示"};state.queue=state.library.slice();state.index=2;state.visualMode="cover";syncVisualModeUI();switchTab("now");renderNowPlaying();renderPlayIcons();');
    await wait(230);
    for (const kind of ['play','pause','like','unlike','prev','next','loading']) check('player '+kind,await main('LumiPlayerMotion.demo("'+kind+'")'));
    await main('LumiPlayerMotion.stop();triggerMetaSwap();');
    await wait(200);
    check('cover trail from track state',await main('!!document.querySelector("#art3dCard .lmp-note")'));
    await main('renderSyncedLyrics([document.getElementById("lyricsBox")],["日光穿过薄雾","风从远处吹来","微光点亮了海面","星星落在水中"].map((text,i)=>({time:i,text})),1,true);const qaBox=document.getElementById("lyricsBox");LumiFocusLyrics.line(qaBox,qaBox.querySelector(".active"),"qa",1,true);');
    await wait(170); check('current lyric',await main('!!document.querySelector("#lyricsBox .lm-lyric-trace")'));
    await main('document.querySelector(".lmp-trail")?.getAnimations({subtree:true}).forEach(a=>{a.pause();a.currentTime=445;});');
    await shot(win,'player');
    await main('state.visualMode="vinyl";syncVisualModeUI();');
    check('vinyl trail',await main('LumiPlayerMotion.demo("track") && !!document.querySelector("#artFrame .lmp-note")'));
    check('vinyl radial spectrum with trail',await main(`(()=>{
      const c=document.querySelector('#vinylStage #radialCanvas');
      if (!c || !c.getBoundingClientRect().width || getComputedStyle(c).visibility!=='visible') return false;
      drawSpectrumFrame(true);
      const data=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
      const hits=Array.from({length:64},(_,i)=>{
        const a=i*Math.PI/32;
        const x=Math.floor(c.width/2+134*Math.cos(a)), y=Math.floor(c.height/2+134*Math.sin(a));
        return data[4*(y*c.width+x)+3]>0;
      });
      return hits.every(Boolean) && new Set(smoothRadial).size>8 && !!document.querySelector('#artFrame .lmp-note');
    })()`));
    await main('document.querySelector(".lmp-trail")?.getAnimations({subtree:true}).forEach(a=>{a.pause();a.currentTime=425;});');
    await wait(410); await shot(win,'vinyl');
    await main('switchTab("online")'); await wait(120);
    check('search indicator',await main('LumiPlayerMotion.demo("search")'));
    await main('switchTab("now");LumiPlayerMotion.stop()');
    check('no previous overlays',await main('!document.querySelector(".lmp-trail,.lmp-search,.lmp-loading")'));
    createLyricsWindow();
    const lyrics = getLyrics(); watch(lyrics); await wait(720);
    await shot(lyrics,'initial-lyric');
    const line={title:'Lumi',artist:'演示',line:'微光点亮了海面',nextLine:'星星落在水中',playing:true,index:2};
    for (const channel of ['lyrics:line','lyrics:changed']) lyrics.webContents.send(channel,line);
    await wait(195); check('desktop lyric deduplicated',await run(lyrics,'document.querySelectorAll(".lm-lyric-trace").length===1'));
    await shot(lyrics,'lyrics');
    lyrics.webContents.send('lyrics:line',{...line,playing:false});
    await wait(95);check('paused lyric',await run(lyrics,'!document.querySelector(".lm-lyric-trace")'));
    await shot(pet,'initial-pet');
    await pup('lumiMotion.setDirectorAuto(false);lumiMotion.wake();lumiMotion.setStance("calm_float",{force:true,lockStance:false});');
    const n = await pup('LumiMotionLibrary.MOODS.filter(m=>{lumiMotion.setMood(m);const node=document.querySelector(".pet-face-fx [data-mood="+m+"]");return node && getComputedStyle(node).display!=="none"}).length');
    console.log('moods',n);check('16 visor effects',n===16);
    await pup('lumiMotion.setMood("starry")'); await wait(310); await shot(pet,'pet');
    for(const name of ['dance','dance','kungfu','kungfu','sword_dance','sword_flight']) {
      pet.webContents.send('pet:activity',{activity:name});
      let detail;
      for(let i=0;i<26;i++) {
        await wait(85);
        detail=await pup('lumiPetVideo.getState()');
        if(detail?.playing)break;
      }
      const id = detail?.clip || name;
      const fx = await pup('(()=>{const g=document.querySelector(".pet-stage-fx [data-act="+document.body.dataset.videoAction+"]");return [g?.getBoundingClientRect().width,document.getElementById("petActionVideo").muted,document.body.className]})()');
      if(!fx[0])console.log('video',name,detail,fx);
      check('video '+id,detail?.playing && fx[0]>0 && fx[1]);
      if(detail?.playing){await wait(375);await shot(pet,id);}
      check('release '+id,await pup('lumiPetVideo.stop();!document.body.classList.contains("video-action-active") && !document.body.dataset.videoAction'));
    }
    const inspect = process.env.LUMI_MOTION_GALLERY;
    if(inspect && fs.existsSync(inspect)) {
      const gallery = new BrowserWindow({width:1340,height:900,show:false,frame:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
      watch(gallery); await gallery.loadFile(inspect);await wait(520);
      await shot(gallery,'gallery');
      check('gallery',await run(gallery,'!!document.querySelector("iframe") && !!window.LumiAgentMotion && !!window.LumiPlayerMotion'));
      await run(gallery,'document.querySelector("[data-action=dance]")?.click()');await wait(820);
      await shot(gallery,'gallery-dance');
      gallery.setSize(456,880);await wait(550);await shot(gallery,'gallery-narrow');
      check('gallery narrow',await run(gallery,'document.documentElement.scrollWidth<=innerWidth'));
      gallery.destroy();
    }
    check('offline speech idle, no wake by default',await main('LumiStudio.asr && LumiStudio.cosy && !LumiStudio.wake && LumiStudio.phase==="idle" && document.querySelector("#voiceDeck").hidden'));
    check('shared voices',await main('Array.from(document.querySelector("#voiceOutputName").options).filter(o=>o.value.startsWith("CosyVoice")).length===2') &&
      await pup('LumiSynthesis.resolve("CosyVoice · 中文女",()=>null,true).cosy===true'));
    const work=await main('(async()=>{const ctx=new OfflineAudioContext(1,48000,48000);await ctx.audioWorklet.addModule("voice-worklet.js");const w=new AudioWorkletNode(ctx,"lumi-capture",{numberOfInputs:2});let n=0;w.port.onmessage=e=>n+=e.data.mic?.length||0;const s=ctx.createBufferSource();s.buffer=ctx.createBuffer(1,48000,48000);s.connect(w);w.connect(ctx.destination);s.start();const result=await ctx.startRendering();await new Promise(r=>setTimeout(r,160));return [n,result.getChannelData(0).every(v=>v===0)]})()');
    console.log('worklet samples and silence',work);
    check('worklet downsamples without monitor',work[0]===15360&&work[1]);
    await pup('window.lumi.onPetSettings(s=>window.__voiceInPet=s.voiceOutputName);true');
    await main('window.lumi.voiceOutputSetPreference("CosyVoice · 中文女")');
    await wait(150);
    check('preference reaches pet and island status',await pup('window.__voiceInPet==="CosyVoice · 中文女"') &&
      await main('window.lumi.voiceStudio("status").then(s=>s.voiceName==="CosyVoice · 中文女")'));
    await main('window.__snapshot("settings")');
    await main('document.querySelector("[data-category=ai]").click();document.querySelector(".studio-card").scrollIntoView({block:"center"})');
    await wait(450);
    check('voice card layout',await main('(()=>{const s=document.querySelector(".studio-card");return s.offsetWidth>230&&s.scrollWidth<=s.offsetWidth+2})()'));
    await shot(win,'voice-settings');
    if(process.env.LUMI_QA_SPEECH){
      const fixture=fs.readFileSync(process.env.LUMI_QA_SPEECH);
      if(fixture.length>500000||fixture.toString('ascii',0,4)!=='RIFF')throw Error('Invalid speech fixture');
      // A synthetic MediaStream. No device access or speaker connection.
      await main('(async()=>{audio.pause();audio.muted=true;ensureGraph();await ctx.resume();const src=ctx.createBufferSource();src.buffer=await ctx.decodeAudioData(Uint8Array.from(atob("'+fixture.toString('base64')+'"),c=>c.charCodeAt(0)).buffer);const out=ctx.createMediaStreamDestination();src.connect(out);window.__fakeTrack=out.stream.getAudioTracks()[0];Object.defineProperty(navigator.mediaDevices,"getUserMedia",{value:async opts=>{if(opts.video||!opts.audio.echoCancellation)throw Error("constraints");src.start(ctx.currentTime+.4);return out.stream}});return true})()');
      const capture=qa.fakeCapture();
      await main('window.lumi.voiceStudio("wake")');
      for(let n=0;n<130&&!['idle','preview'].includes(capture.phase);n++)await wait(100);
      const end=capture.snapshot();
      console.log('synthetic capture',end.phase,end.action,end.error,await main('window.__fakeTrack.readyState'));
      if(end.phase!=='preview'||end.mode!=='main'||end.action!=='pause'||await main('window.__fakeTrack.readyState')!=='ended')throw Error('Speech capture failed');
      await main('window.lumi.voiceStudio("wake")');
    }else win.webContents.send('studio:state',{type:'voice',phase:'preview',asr:true,cosy:true,mode:'main',text:'暂停播放',voiceName:'CosyVoice · 中文女',action:'pause'});
    await wait(100);
    check('review before applying',await main('!document.querySelector("#voiceDeck").hidden&&document.querySelector("#deckOk").textContent==="确认 · 暂停播放"'));
    await shot(win,'voice-review');
    check('no console errors',!errors.length);
    console.log('errors',errors,'total',Object.keys(checks).length);
    clearTimeout(guard);app.exit(Object.values(checks).every(Boolean)?0:1);
  } catch(e) {console.error(e.stack);app.exit(2);}
};
