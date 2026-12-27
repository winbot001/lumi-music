'use strict';
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.LumiMusicSearch=api;})(globalThis,function(){
  const PROVIDERS=Object.freeze([
    {id:'netease',name:'网易云音乐',url:q=>'https://music.163.com/#/search/m/?s='+encodeURIComponent(q)+'&type=1'},
    {id:'qq',name:'QQ 音乐',url:q=>'https://y.qq.com/n/ryqq/search?w='+encodeURIComponent(q)},
    {id:'kugou',name:'酷狗音乐',url:q=>'https://www.kugou.com/yy/html/search.html#searchType=song&searchKeyWord='+encodeURIComponent(q)},
    {id:'web',name:'网页音乐资源',url:q=>'https://www.bing.com/search?q='+encodeURIComponent(q+' 歌曲 官方 音乐来源')}
  ]);
  const clean=x=>typeof x==='string'?x.trim().slice(0,120):'';
  const norm=x=>clean(x).normalize('NFKC').toLowerCase().replace(/[\s《》“”"'·.,，。—_-]+/g,'');
  const isLocal=t=>t?.kind==='local'&&typeof t.id==='string'&&/^local-[a-z0-9-]{1,80}$/i.test(t.id)&&typeof t.path==='string'&&!!t.path&&typeof t.stream==='string'&&t.stream.startsWith('lumi://file/');
  function parse(text){
    const raw=typeof text==='string'?text.trim():'';
    const link=raw.match(/^(?:请|帮我|给我)*(?:播放链接|播放音频链接|播放网络链接)\s*[:：]?\s*(.+)$/i);if(link)return {kind:'link',url:link[1].trim().slice(0,1200)};
    if(!raw||raw.length>180)return null;
    const selection=raw.match(/^点播候选 ([1-8]) ([a-f0-9]{32})$/);
    if(selection)return {kind:'choose',index:Number(selection[1]),token:selection[2]};
    const match=raw.match(/^(?:请|帮我|给我|Lumi[，,\s]*)*(在线搜索歌曲|网上搜索歌曲|网页搜索歌曲|搜索歌曲|搜索音乐|搜歌曲|搜歌|查找歌曲|找歌曲|找歌|点歌|播放歌曲|播放音乐|播放|放一首|来一首|我想听|想听|搜一下歌曲|搜一下音乐)\s*[:：]?\s*(.+?)\s*[。！!？?]?$/i);
    if(!match)return null;
    let query=clean(match[2]).replace(/^(?:一首|一曲|一段)\s*/,'').trim();
    if(!query||/^(?:音乐|歌曲|当前|继续|随机|上一首(?:歌|歌曲)?|下一首(?:歌|歌曲)?|第一首|第二首|播放列表|全部|本地音乐|暂停|开始|停止|一下|全部歌曲|队列|歌单|就好|了|这首|那首)$/.test(query)||/[,，;；\n]|(?:然后|并且|同时|再把|并把|之后|并播放|再播放)/.test(query))return null;
    let artist='',title='';
    const quoted=query.match(/^(.*?)\s*《([^《》]+)》$/);
    if(quoted){artist=clean(quoted[1].replace(/的$/,''));title=clean(quoted[2]);}
    const by=query.match(/^(.+?)的(?:歌曲|歌|音乐)$/);
    if(by&&!title){artist=clean(by[1]);query=artist;}
    return {kind:/^(?:在线搜索|网上搜索|网页搜索|搜索|搜|查找|找)/.test(match[1])?'search':'play',query:clean(artist&&title?artist+' '+title:title||query),artist,title};
  }
  function links(query,provider='domestic'){
    const q=clean(query);if(!q)return [];try{encodeURIComponent(q);}catch{return [];}
    return PROVIDERS.filter(p=>provider==='domestic'||provider===p.id).map(p=>({id:p.id,label:p.name,url:p.url(q)}));
  }
  // Catalog metadata and official listening pages only; no stream URL is ever inferred.
  function catalogQueries(query){
    const q=clean(query);return q?[q+' 歌曲 音乐 官方',q+' 歌曲 site:music.163.com',q+' 歌曲 site:y.qq.com',q+' 歌曲 site:kugou.com']:[];
  }
  function weaveResults(batches){
    const lists=(Array.isArray(batches)?batches:[]).map(r=>Array.isArray(r?.results)?r.results:[]),rows=[];
    for(let i=0;i<18;i++)for(const l of lists)if(l[i])rows.push(l[i]);
    return pageResults(rows);
  }
  function discoveryOutcome(enabled,batches){
    if(!enabled)return {mode:'disabled',results:[],responded:0,failed:0};
    const rows=Array.isArray(batches)?batches:[];
    const responded=rows.filter(r=>r?.ok===true||r?.reason==='empty').length;
    const results=weaveResults(rows.filter(r=>r?.ok===true));
    return {mode:results.length?'matched':responded?'empty':'unavailable',results,responded,failed:rows.length-responded};
  }
  function discoveryMessage(outcome,hasPlayable=false){
    const r=outcome||{},n=Array.isArray(r.results)?r.results.length:0;
    if(r.mode==='disabled')return '联网搜索已关闭。';
    if(r.mode==='matched'&&n)return '找到 '+n+' 条曲目相关网页，'+(hasPlayable?'网页结果并非播放音源。':'暂无可直接在 Lumi 播放的在线音源。')+(r.failed?' 部分搜索未能返回结果。':'');
    if(r.mode==='empty')return '已返回的搜索中没有匹配曲目。'+(r.failed?' 部分搜索未能返回结果。':'');
    return '联网搜索暂不可用，请稍后重试。';
  }
  function pageResults(rows){
    const found=[],seen=new Set();
    for(const r of Array.isArray(rows)?rows:[]){
      let u;try{u=new URL(r?.url);}catch{continue;}
      if(u.protocol!=='https:'||u.username||u.password||u.port||u.href.length>1400)continue;
      const h=u.hostname,p=u.pathname+(u.hash.startsWith('#/')?u.hash.slice(1).split('?')[0]:'');
      let source='';
      if((h==='music.163.com'||h==='y.music.163.com')&&/^(?:\/)?\/(?:m\/)?(?:song|artist|album)(?:\/|$)/i.test(p))source='网易云音乐';
      else if(h==='y.qq.com'&&/^\/n\/(?:ryqq(?:_v2)?\/(?:songDetail|albumDetail|singer)|yqq\/(?:song|album|singer))(?:\/|$)/i.test(p))source='QQ 音乐';
      else if((h==='www.kugou.com'||h==='m.kugou.com')&&/^\/(?:song(?:-\d+)?|mixsong|album|singer)(?:\/|$)/i.test(p))source='酷狗音乐';
      else if(h.endsWith('.bandcamp.com')&&/^\/(?:track|album)\/[^/]+\/?$/i.test(p))source='Bandcamp';
      else if(h==='www.jamendo.com'&&/^\/(?:track|album)\/\d+(?:\/|$)/i.test(p))source='Jamendo';
      else if(h==='musicbrainz.org'&&/^\/(?:recording|release|artist)\/[a-f0-9-]{36}$/i.test(p))source='MusicBrainz（曲目资料）';
      if(!source||/\.(?:mp3|m4a|aac|wav|flac|ogg|mp4|m3u8)(?:$|[?#])/i.test(u.href)||seen.has(u.href))continue;
      const title=clean(r.title).replace(/[\x00-\x1f\x7f]/g,' ');if(!title)continue;
      seen.add(u.href);found.push({title,url:u.href,source});if(found.length>=8)break;
    }return found;
  }
  function find(tracks,request){
    const q=norm(request?.query),a=norm(request?.artist),t=norm(request?.title);
    if(!q)return {matches:[],total:0,exactId:null};
    const ranked=[];const seen=new Set();
    for(const track of Array.isArray(tracks)?tracks:[]){
      if(!isLocal(track)||seen.has(track.id))continue;
      const title=norm(track.title),artist=norm(track.artist),album=norm(track.album);
      if(a&&!artist.includes(a))continue;
      if(t&&!title.includes(t))continue;
      const exact=t?title===t&&(!a||artist===a):!a&&(title===q||artist+title===q||title+artist===q||artist+'的'+title===q);
      const score=exact?100:a||t?50:title.includes(q)?40:artist.includes(q)?30:(artist+title).includes(q)||(title+artist).includes(q)?25:album.includes(q)?10:0;
      if(score){seen.add(track.id);ranked.push({id:track.id,title:clean(track.title)||'未知歌曲',artist:clean(track.artist),album:clean(track.album),score});}
    }
    ranked.sort((x,y)=>y.score-x.score);
    const exact=ranked.filter(x=>x.score===100);
    return {matches:ranked.slice(0,8).map(({score,...x})=>x),total:ranked.length,exactId:exact.length===1?exact[0].id:null};
  }
  function sanitize(data){
    if(!data||!Number.isSafeInteger(data.total)||data.total<0||!Array.isArray(data.matches)||data.matches.length>8||data.total<data.matches.length)return null;
    const seen=new Set(),matches=[];
    for(const x of data.matches){if(!x||typeof x.id!=='string'||!/^local-[a-z0-9-]{1,80}$/i.test(x.id)||seen.has(x.id)||!clean(x.title))return null;seen.add(x.id);matches.push({id:x.id,title:clean(x.title),artist:clean(x.artist),album:clean(x.album)});}
    if(data.exactId!==null&&!seen.has(data.exactId))return null;
    return {matches,total:data.total,exactId:data.exactId};
  }
  const validRequest=x=>x&&typeof x.query==='string'&&x.query.length>0&&x.query.length<=120&&typeof x.artist==='string'&&x.artist.length<=120&&typeof x.title==='string'&&x.title.length<=120;
  return Object.freeze({parse,links,pageResults,catalogQueries,weaveResults,discoveryOutcome,discoveryMessage,find,sanitize,isLocal,validRequest});
});