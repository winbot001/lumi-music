'use strict';
const $=id=>document.getElementById(id);
const frames=[$('oldFrame'),$('newFrame')];
const categories=[
  {id:'atom',label:'原子动作',entries:[
    ['startup','开机苏醒',1.68],['sleepyStretch','困倦伸懒腰',2.1],['doubleNod','认可 · 双点头',1.24],['thinkTap','思考 · 托腮',2.06],['leanLeft','侧头聆听 · 左',1.58],['leanRight','侧头好奇 · 右',1.61],['lookAround','环顾四周',1.88],['quickNod','轻点头',.94],['shrug','疑惑耸肩',1.46],['antennaFlick','天线轻弹',1.11],['antennaSweep','天线扫描',1.37],['stretch','舒展身体',1.76],['happyPulse','开心轻跃',1.46],['curiousPeek','好奇探头',1.51],['listenTilt','认真倾听',1.74],['surprisedLook','意外惊讶',1.36],['happyWave','挥手问好',1.84],['doubleWave','双手招呼',2.12],['doubleTake','回头确认',1.68],['ponder','认真琢磨',1.94],['winkFlash','俏皮眨眼',1.06],['excitedShiver','小小激动',1.43],['cheer','开心庆祝',1.82],['tinyHop','轻柔跳起',1.27],['proudPuff','小小得意',1.81],['danceLeft','跟拍 · 左',1.37],['danceRight','跟拍 · 右',1.39],['danceSpin','节奏回旋',1.66]]},
  {id:'stance',label:'姿态',entries:[['calm_float','轻松悬浮'],['daydream','走神放空'],['curious_scan','好奇观察'],['bored_slump','无聊耷拉'],['drowsy','昏昏欲睡'],['deep_sleep','深睡'],['vibe_chill','轻音乐'],['vibe_groove','律动'],['vibe_hype','高能'],['shy_peek','害羞偷看'],['sulky','小闹别扭'],['focus_quiet','安静专注'],['wooden_fish','安静敲木鱼'],['charging_sip','捧杯休息']]},
  {id:'sequence',label:'小剧场',entries:[['drowsy_fight','困意挣扎'],['signal_hunt','找寻信号'],['caught_staring','偷看被发现'],['self_check','自检'],['groove_buildup','跟节奏渐入佳境'],['overheat_poke','受到打扰'],['morning_stretch','晨起伸展'],['daydream_drift','放空回神'],['proud_encore','得意安可'],['shy_hide','害羞躲藏']]},
  {id:'face',label:'表情',entries:[['idle','平静'],['curious','好奇'],['happy','开心'],['surprised','惊讶'],['focus','专注'],['listen','聆听'],['thinking','思考'],['wink','眨眼'],['proud','得意'],['sleep','困倦闭目'],['drowsy','犯困'],['shy','害羞'],['sulky','别扭'],['starry','星星眼'],['dizzy','晕眩'],['calm_closed','闭眼平静']]},
  {id:'phase',label:'对话阶段',entries:[['listening','正在聆听'],['thinking','正在思考'],['searching','查找资料'],['executing','执行任务'],['done','结束并恢复']]},
  {id:'speech',label:'口型预演',entries:[['listen','温柔聆听'],['think','认真解释'],['happy','开心回应'],['calm','平静安慰']]},
];
const scripts={listen:'嗯，我在听。你慢慢说。',think:'让我想一想，先把关键点理清楚。',happy:'完成啦！今天又向前了一小步。',calm:'不急，我们一步一步来。'};
const insights={
  startup:'先抬眼、压低重心，再从机身到手臂逐一苏醒；天线最后回弹。',
  sleepyStretch:'困倦不是一次快速摆头，而是先缩身、慢慢舒展、最后松下来。',
  thinkTap:'目光向上，手稍后到位，托腮停留片刻，避免像重复敲击的机械臂。',
  happyWave:'目光先找你，肩部和肘部自然接续，挥手结束后有余韵。',
  doubleWave:'两只手不完全镜像，左右手交替幅度与到达时机。',
  listenTilt:'先给目光，再轻微侧头；听的时候减少多余动作。',
  cheer:'先蓄力，再轻跃庆祝，肩和双臂分时抵达高点，再逐渐收势。',
  surprisedLook:'先出现眼睛惊讶，再有身体退缩与天线回弹，不夸张抖动。',
  proudPuff:'胸口略抬、头向上，双手自然分开，有一点得意但不做作。',
  danceSpin:'仅做小范围节奏旋转表现，不要求移动桌宠窗口。六段新视频继续保留。',
};
const categoryText={atom:'留意眼睛、头部、肩肘和天线是否有前后关系。旧版常同步起止，新版每个动作都重新排过时间点。',stance:'保持身体稳定，靠不同的重心、眼神与双臂角度表达个性。',sequence:'每个表演有起伏和停顿；旧版关键帧结束瞬间可能回弹到默认姿势，候选强调连续收势。',face:'不再只靠眼条缩放，改成可以自然过渡的眼形、细微嘴角与脸颊表现。',phase:'同一个 Lumi，用不同的目光和身体反应表示当前状态，不把许多常驻动作混在一起。',speech:'当前仅演示视觉表演节奏。后续实际语音须基于朗读开始、边界和结束事件，静默时自动闭口。'};
let category=categories[0],selection=category.entries.find(x=>x[0]==='happyWave'),seq=0;const ready=new Set(),acks=new Set();let timeout;
function renderCategories(){
  $('categories').replaceChildren(...categories.map(c=>{const b=document.createElement('button');b.textContent=c.label;b.setAttribute('aria-selected',String(c===category));b.onclick=()=>setCategory(c.id);return b;}));
}
function renderEntries(){
  const term=$('search').value.trim().toLowerCase();
  $('entries').replaceChildren(...category.entries.filter(x=>x[0].toLowerCase().includes(term)||x[1].includes(term)).map(entry=>{
    const b=document.createElement('button');b.className='entry';b.setAttribute('role','option');b.setAttribute('aria-selected',String(entry===selection));
    const label=document.createElement('span');label.textContent=entry[1];const time=document.createElement('small');time.textContent=entry[2]?entry[2].toFixed(2)+'s':category.id==='sequence'?'剧场':category.id==='stance'?'持续':'状态';
    b.append(label,time);b.onclick=()=>{selection=entry;renderEntries();play();};return b;
  }));
  $('listCount').textContent=category.entries.length;
}
function updateTitle(){ $('currentTitle').textContent=selection[1];$('categoryLabel').textContent=category.label;
  $('insightTitle').textContent=category.id==='speech'?'口型与肢体节奏（无声）':'关注表现差异';
  $('insightText').textContent=insights[selection[0]]||categoryText[category.id];
  $('scriptLine').hidden=category.id!=='speech';$('lineText').textContent=scripts[selection[0]]||'';
}
function send(type,id){
  if(ready.size!==2){$('status').textContent='舞台正在准备，请稍候…';return;}
  const requestId=++seq;acks.clear();clearTimeout(timeout);
  for(const f of frames)f.contentWindow.postMessage({kind:'lumi-performance-studio',id,type,requestId},'*');
  $('status').textContent='正在同步播放…';
  timeout=setTimeout(()=>{if(acks.size<2)$('status').textContent='舞台暂未响应，尝试重新加载页面。';},3500);
}
function play(){updateTitle();send(category.id,selection[0]);}
function setCategory(id){const next=categories.find(x=>x.id===id);if(!next)return false;category=next;selection=category.entries[0];$('search').value='';renderCategories();renderEntries();play();return true;}
$('replay').onclick=play;$('reset').onclick=()=>{send('reset','');$('status').textContent='恢复待机';};$('search').addEventListener('input',renderEntries);
addEventListener('message',e=>{
  const index=frames.findIndex(f=>f.contentWindow===e.source);if(index<0)return;const p=e.data;
  if(p?.kind==='lumi-stage-ready'){ready.add(index);if(ready.size===2){$('status').textContent='双舞台就绪';play();}}
  else if(p?.kind==='lumi-stage-result'&&p.requestId===seq){acks.add(index);if(acks.size===2){clearTimeout(timeout);$('status').textContent=p.ok?'双舞台同步 · 可继续选择':'有一侧未成功，请重播';}}
});
window.performanceStudio={categories,play:(type,id)=>{const c=categories.find(x=>x.id===type);const entry=c?.entries.find(x=>x[0]===id);if(!entry)return false;category=c;selection=entry;renderCategories();renderEntries();play();return true;},ready:()=>ready.size===2};
for(const f of frames)f.addEventListener('load',()=>f.contentWindow.postMessage({kind:'lumi-performance-studio',type:'hello'},'*'));
renderCategories();renderEntries();updateTitle();