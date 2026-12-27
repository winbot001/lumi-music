'use strict';
(() => {
  const id = key => document.getElementById(key);
  const pick = (list,active) => document.querySelectorAll(list).forEach(el=>el.setAttribute('aria-pressed',String(el===active)));
  const send = msg => id('portrait').contentWindow.postMessage(msg,'*');
  const moods = {starry:'星星眼',happy:'开心',shy:'害羞',idle:'待机',curious:'好奇',surprised:'惊讶',focus:'专注',listen:'聆听',thinking:'思考',wink:'眨眼',proud:'得意',sleep:'睡觉',drowsy:'犯困',sulky:'生气',dizzy:'晕乎乎',calm_closed:'闭目'};
  const reduced = matchMedia('(prefers-reduced-motion:reduce)');
  let actionTimer;
  for (const [key,label] of Object.entries(moods)) id('mood').add(new Option(label,key));
  function chooseMood() {
    clearTimeout(actionTimer);pick('[data-action]',null);send({lumiMood:id('mood').value});
  }
  id('mood').onchange = chooseMood;
  id('stop').onclick = chooseMood;
  for(const b of document.querySelectorAll('[data-action]')) b.onclick=()=>{
    pick('[data-action]',b);send({lumiAction:b.dataset.action});clearTimeout(actionTimer);
    actionTimer=setTimeout(()=>pick('[data-action]',null),8200);
  };
  const labels = ['待机','聆听','思考','搜索','识别','执行','完成','失败'];
  const moodMap = ['idle','listen','thinking','curious','focus','focus','happy','surprised'];
  LumiAgentMotion.names.forEach((name,i)=>{
    const button=document.createElement('button');
    button.innerHTML=LumiAgentMotion.icon(name)+labels[i];
    button.onclick=()=>{
      pick('#signals button',button);
      button.querySelector('svg').replaceWith(button.querySelector('svg').cloneNode(true));
      button.querySelector('.ma-meter')?.setAttribute('stroke-dasharray','62 100');
      id('mood').value=moodMap[i];chooseMood();
    };
    button.setAttribute('aria-pressed',String(i===3));
    id('signals').append(button);
  });
  id('live').textContent='点选状态，联动桌宠';
  id('start').onclick=()=>LumiAgentMotion.start();
  function motionPreference(){
    id('start').disabled=reduced.matches;
    id('start').title=reduced.matches?'系统已开启减少动态效果':'播放启动动画';
    id('help').textContent=reduced.matches?'系统已开启减少动态效果':'再次点击跳舞或练功可切换动作';
  }
  reduced.addEventListener('change',motionPreference);motionPreference();
  const tracks=[
    ['潮汐以北','tide.svg',['晚风停在岸边','微光点亮了海面','潮声在远处回旋','夜色铺满了山巅']],
    ['晴空来信','../assets/covers/demo-3.svg',['云从指尖滑过','小船停在月亮下','海平线轻轻起伏','捎来晴天的消息']],
    ['云端漫步','../assets/covers/demo-6.svg',['风里有一粒星','在云海中旅行','从一座岛到另一座岛','等日出染红眼睛']]
  ];
  let track=0, line=1, playing=false, frame=0;
  const liked=new Set();
  function showLine(){
    const box=id('lyricsBox'), words=tracks[track][2];
    box.replaceChildren();
    for(const d of [-1,0,1]){
      const row=document.createElement('div');row.className='lyric-line'+(d?'':' active');
      row.textContent=words[(line+d+words.length)%words.length];
      box.append(row);
    }
    LumiFocusLyrics.line(box,box.children[1],track,line,true);
  }
  function nextLine(){ line=(line+1)%tracks[track][2].length;showLine(); }
  function showTrack(dir){
    track=(track+dir+tracks.length)%tracks.length;line=1;
    const [title,src]=tracks[track];
    id('sequence').textContent='0'+(track+1)+' / 03';id('track').textContent=title;
    id('album').src=src; id('album').alt=title;id('label').src=src;
    id('btnLike').setAttribute('aria-pressed',String(liked.has(track)));
    showLine();LumiPlayerMotion.demo('track');
  }
  id('btnNext').onclick=()=>showTrack(1);
  id('btnPrev').onclick=()=>showTrack(-1);
  id('changeLine').onclick=nextLine;
  id('btnLike').onclick=()=>{
    if(liked.has(track))liked.delete(track);else liked.add(track);
    id('btnLike').setAttribute('aria-pressed',String(liked.has(track)));
  };
  id('btnPlay').onclick=()=>{
    playing=!playing;
    id('btnPlay').querySelector('use').setAttribute('href',playing?'#i-pause':'#i-play');
    id('btnPlay').setAttribute('aria-label',playing?'暂停演示':'播放演示');
    document.body.classList.toggle('playing',playing);
    clearInterval(frame);
    if(playing){nextLine();frame=setInterval(nextLine,3200);}
    else LumiFocusLyrics.line(id('lyricsBox'),id('lyricsBox').children[1],track,line,false);
  };
  id('load').onclick=()=>{LumiPlayerMotion.demo('loading');LumiPlayerMotion.demo('search');};
  for(const key of ['cover','vinyl'])id(key).onclick=()=>{
    pick('.switch button',id(key));id('artFrame').hidden=key!=='vinyl';id('art3dCard').hidden=key!=='cover';
    LumiPlayerMotion.demo('track');
  };
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden) {chooseMood();if(playing)id('btnPlay').click();}
  });
  showTrack(0);
  let phase='focusing', remaining=570;
  function timer(next) {
    const done=next==='completed';
    if(!done && !remaining)remaining=570;
    if(done){remaining=0;LumiFocusLyrics.focus({phase:'focusing',progress:1});}
    phase=next;
    LumiFocusLyrics.focus({phase,event:done?'complete':'',progress:1-remaining/1500});
    id('clock').textContent=[Math.floor(remaining/60),remaining%60].map(n=>String(n).padStart(2,'0')).join(':');
    id('clockState').textContent=done?'本轮完成':phase==='paused'?'已暂停':'专注中';
    id('timerBtn').querySelector('path').setAttribute('d',phase==='focusing'?'M9 6v12m6-12v12':'M8 5v14l10-7Z');
  }
  id('btnFocusCapsule').onclick=()=>timer(phase==='focusing'?'paused':'focusing');
  id('finish').onclick=()=>timer('completed');
  timer('focusing');
  setInterval(()=>{if(!document.hidden && phase==='focusing'){remaining--;timer(remaining?'focusing':'completed');}},1000);
})();
