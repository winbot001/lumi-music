// SPDX-License-Identifier: MIT
(function(){
  'use strict';
  const bridge=window.lumi;
  if(!bridge?.voiceStudio)return;
  const $=q=>document.querySelector(q);
  const control=op=>bridge.voiceStudio(op);
  const studio=window.LumiStudio={enhanced:true,asr:false,stream:true,cosy:false,phase:'idle'};
  const commandNames={next:'下一首',prev:'上一首',pause:'暂停播放',resume:'继续播放',open:'打开主窗口',
    'focus-start':'开始专注','focus-pause':'暂停专注','focus-resume':'继续专注'};
  const modules=new WeakMap();
  let graph=null;
  function close(){
    const g=graph;if(!g)return;
    graph=null;
    if(g.stream)for(const t of g.stream.getTracks()){t.onended=null;t.stop()}
    if(g.work)g.work.port.onmessage=null;
    for(const n of [g.work,g.source,g.sink])try{n?.disconnect()}catch{}
    if(g.ref&&g.work)try{g.ref.disconnect(g.work)}catch{}
  }
  async function record(id){
    close();
    const g=graph={id};
    const send=msg=>{if(graph===g)bridge.studioInput({id,...msg})};
    const fault=()=>{if(graph===g){send({kind:'fault'});close()}};
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:{
        channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
      if(g!==graph){for(const t of stream.getTracks())t.stop();return}
      g.stream=stream;
      stream.getAudioTracks()[0].onended=fault;
      ensureGraph();
      if(!ctx||!ctx.audioWorklet)throw Error();
      if(!modules.has(ctx))modules.set(ctx,ctx.audioWorklet.addModule('voice-worklet.js').catch(e=>{modules.delete(ctx);throw e}));
      await Promise.all([modules.get(ctx),ctx.resume()]);
      if(g!==graph)return;
      g.source=ctx.createMediaStreamSource(g.stream);
      g.work=new AudioWorkletNode(ctx,'lumi-capture',{numberOfInputs:2,numberOfOutputs:1,outputChannelCount:[1]});
      g.work.onprocessorerror=fault;
      const filter=new window.LumiAEC.EchoCanceller();
      g.work.port.onmessage=e=>{
        if(g!==graph)return;
        if(e.data.end){send({kind:'flushed'});close();return}
        const pcm=filter.process(e.data.mic,e.data.ref);
        send({kind:'samples',pcm:new Uint8Array(pcm.buffer)});
      };
      // Never route microphone samples back to the speakers.
      g.sink=ctx.createGain();g.sink.gain.value=0;
      g.source.connect(g.work,0,0);
      if(analyser){g.ref=analyser;analyser.connect(g.work,0,1)}
      g.work.connect(g.sink).connect(ctx.destination);
      send({kind:'started'});
    }catch{fault()}
  }
  bridge.onStudioMic(({cmd,id})=>{
    if(cmd==='start'){void record(id);return}
    if(graph?.id!==id)return;
    if(cmd==='flush'&&graph.work){graph.work.port.postMessage('flush');return}
    if(cmd==='flush')bridge.studioInput({kind:'flushed',id});
    close();
  });
  function update(data){
    if(!data?.type)return;
    Object.assign(studio,data);
    const idle=data.phase==='idle',wake=data.mode==='wake',island=data.mode==='island';
    const mount=$('#voiceDeck');
    const reviewing=data.phase==='preview',talking=data.phase==='speaking';
    const captions={listening:'正在听你说话',transcribing:'正在整理文字',preview:'识别结果',speaking:'正在试听'};
    const active=!idle||!!data.error;
    const mic=$('#studioWake');
    mic.setAttribute('aria-pressed',String(!!data.wake));
    mic.disabled=!data.asr;
    $('#studioASR').disabled=!data.asr;
    $('#studioASR').setAttribute('aria-pressed',String(!!studio.enhanced&&data.asr));
    $('#studioStream').setAttribute('aria-pressed',String(!!studio.stream));
    $('#studioAsrStatus').textContent=data.asr?'SenseVoice · Silero VAD · 回声消除':'未找到本地模型，请检查语音包';
    $('#studioTone').textContent=data.voiceName+'  /  '+(data.cosy?'CosyVoice 已就绪':'系统语音');
    $('#studioWakeStatus').textContent=data.wake?'本次开启 · 点击关闭麦克风':'手动开启，最长待机 15 分钟，锁屏即停';
    mount.hidden=island||!active;
    mount.classList.toggle('standby',wake&&!idle);
    $('#deckLabel').textContent=data.requesting?'正在请求麦克风权限':wake&&!idle?'本机监听中 · 你好露米':(captions[data.phase]||'语音提示');
    $('#deckText').textContent=data.error||data.text||(data.phase==='listening'&&!wake?'说完后会自动断句':'');
    $('#deckLevel').value=data.level||0;
    $('#deckLevel').hidden=wake||data.phase!=='listening';
    $('#deckStop').hidden=data.phase!=='listening'||wake;
    $('#deckPlay').hidden=!reviewing&&!talking;
    $('#deckPlay').textContent=talking?'停止试听':'试听';
    $('#deckOk').hidden=!reviewing;
    $('#deckOk').textContent=commandNames[data.action]?'确认 · '+commandNames[data.action]:'填入草稿';
    $('#deckCancel').textContent=wake?'关闭监听':idle?'关闭':'取消';
    if(data.mode==='main'){
      $('#companionVoice').setAttribute('aria-pressed',String(data.phase==='listening'));
      $('#companionVoice').textContent=data.phase==='listening'?'完成':'语音';
    }else if(idle&&!window.lumiLegacyMicActive?.()){
      $('#companionVoice').setAttribute('aria-pressed','false');
      $('#companionVoice').textContent='语音';
    }
  }
  async function request(op){
    try{
      const data=await control(op);
      if(data.type)update(data);
      if(!data.ok&&op==='wake')toast('请先开启语音输入，结束当前录音后重试。');
      if(data.ok&&['asr-off','asr-on','status'].includes(op)){
        renderOutputVoiceChoices();
        refreshVoiceProvider();
      }
    }catch{toast('语音服务暂时不可用')}
  }
  studio.request=request;
  bridge.onStudioState(update);
  $('#studioWake').onclick=()=>request('wake');
  $('#studioASR').onclick=()=>request(studio.enhanced?'asr-off':'asr-on');
  $('#studioStream').onclick=()=>request(studio.stream?'stream-off':'stream-on');
  $('#deckStop').onclick=()=>request('release');
  $('#deckPlay').onclick=()=>request(studio.phase==='speaking'?'stop':'speak');
  $('#deckOk').onclick=()=>request('confirm');
  $('#deckCancel').onclick=()=>request('cancel');
  window.addEventListener('beforeunload',()=>{close();if(studio.mode)void control('cancel')});
  void request('status');
})();
