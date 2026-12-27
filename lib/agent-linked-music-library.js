'use strict';
const crypto=require('node:crypto');
const TYPES=Object.freeze({mp3:'audio/mpeg',wav:'audio/wav',flac:'audio/flac',m4a:'audio/mp4',aac:'audio/aac',ogg:'audio/ogg',opus:'audio/ogg',wma:'audio/x-ms-wma',aiff:'audio/aiff',aif:'audio/aiff'});
const MAX_XML=3*1024*1024,MAX_TRACKS=6000,MAX_DIRS=120,MAX_DEPTH=8,SCAN_MS=45000;
const PROPFIND='<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:displayname/></d:prop></d:propfind>';
function baseAddress(input,testLoopback=false){
  if(typeof input!=='string'||input.length>1500)return null;
  let u;try{u=new URL(input.trim());}catch{return null;}
  const loop=testLoopback&&u.protocol==='http:'&&['127.0.0.1','[::1]'].includes(u.hostname);
  if(u.protocol!=='https:'&&!loop||u.username||u.password||u.search||u.hash||/%(?:2f|5c|00)/i.test(u.pathname)||!u.hostname)return null;
  if(!u.pathname.endsWith('/'))u.pathname+='/';return u;
}
function decodeXml(s){
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,(m,x)=>{
    if(x[0]==='#'){const n=x[1].toLowerCase()==='x'?parseInt(x.slice(2),16):parseInt(x.slice(1),10);return Number.isInteger(n)&&n>0&&n<=0x10ffff&&!((n>=0xd800)&&(n<=0xdfff))?String.fromCodePoint(n):'';}
    return ({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"})[x.toLowerCase()]||'';
  });
}
function containedUrl(href,base,parent){
  if(typeof href!=='string'||!href.trim()||href.length>1800||/[\x00-\x20\\]/.test(href)||/%(?:2f|5c|00)/i.test(href)||/(?:^|\/)(?:\.{1,2}|%2e(?:%2e)?)(?:\/|$)/i.test(href))return null;
  try{const u=new URL(href,parent);if(u.origin!==base.origin||u.username||u.password||u.search||u.hash||!u.pathname.startsWith(base.pathname)||!u.pathname.startsWith(parent.pathname))return null;
    const relative=u.pathname.slice(parent.pathname.length).replace(/\/$/,'');if(relative.includes('/'))return null;
    const decoded=decodeURIComponent(relative);if(/[/\\\x00-\x1f]/.test(decoded)||decoded==='.'||decoded==='..'||/%[a-f0-9]{2}/i.test(decoded))return null;
    return u;
  }catch{return null;}
}
function tag(name,block){const re=new RegExp('<(?:[\\w.-]+:)?'+name+'(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?'+name+'\\s*>','i');return re.exec(block)?.[1]||'';}
function parseListing(xml,base,parent){
  if(typeof xml!=='string'||xml.length>MAX_XML||/<\s*!(?:DOCTYPE|ENTITY)/i.test(xml)||!/<(?:[\w.-]+:)?multistatus(?:\s|>)/i.test(xml))throw Error('invalid-listing');
  const rows=[],seen=new Set(),re=/<(?:[\w.-]+:)?response(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?response\s*>/gi;
  let m;while((m=re.exec(xml))&&rows.length<MAX_TRACKS+MAX_DIRS){
    const href=tag('href',m[1]);if(!href||/<[^>]+>/.test(href))continue;const u=containedUrl(decodeXml(href.trim()),base,parent);
    if(!u||u.href===parent.href||seen.has(u.href))continue;
    const props=[...m[1].matchAll(/<(?:[\w.-]+:)?propstat(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?propstat\s*>/gi)].map(x=>x[1]).filter(b=>/\b200\b/.test(tag('status',b)));
    if(!props.length)continue;
    const data=props.join(''),isDir=/<(?:[\w.-]+:)?collection(?:\s|\/|>)/i.test(data);
    if(isDir){if(!u.pathname.endsWith('/'))u.pathname+='/';seen.add(u.href);rows.push({url:u,isDir:true});continue;}
    const name=decodeURIComponent(u.pathname.split('/').pop()||''),ext=name.split('.').pop()?.toLowerCase(),sizeText=tag('getcontentlength',data).trim(),size=Number(sizeText);
    if(!TYPES[ext]||!sizeText||!Number.isSafeInteger(size)||size<=0)continue;
    seen.add(u.href);rows.push({url:u,isDir:false,name,ext,size});
  }return rows;
}
async function readBounded(res,max){
  if(Number(res.headers.get('content-length'))>max)throw Error('listing-too-large');
  const reader=res.body?.getReader();if(!reader)throw Error('empty-listing');const parts=[];let n=0;try{for(;;){const {value,done}=await reader.read();if(done)break;n+=value.byteLength;if(n>max){await reader.cancel();throw Error('listing-too-large');}parts.push(Buffer.from(value));}}finally{reader.releaseLock();}return Buffer.concat(parts).toString('utf8');
}
function clean(s){return typeof s==='string'?s.trim().replace(/[\x00-\x1f\x7f]/g,' ').slice(0,180):'';}
function norm(s){return clean(s).normalize('NFKC').toLowerCase().replace(/[\s《》“”"'·.,，。—_-]+/g,'');}
function trackFrom(row,id){
  const bare=row.name.replace(/\.[^.]+$/,''),split=bare.match(/^(.+?)\s*[-–—]\s*(.+)$/);
  return {id:'linked-'+id,kind:'online',provider:'linked-library',title:clean(split?split[2]:bare)||'未知曲目',artist:clean(split?split[1]:''),album:'已连接文件库',stream:'lumi://linked/'+id,cover:'',size:row.size,quality:row.ext.toUpperCase()};
}
function createLinkedMusicLibrary({fetchImpl=fetch,allowLoopbackTest=false,makeId=()=>crypto.randomBytes(16).toString('hex')}={}){
  let current=null,epoch=0;
  const guard=(s)=>current===s&&!s.abort.signal.aborted;
  function disconnect(){epoch++;const prev=current;current=null;prev?.abort.abort();return {ok:true,connected:false,count:0};}
  function status(){return {ok:true,connected:!!current?.ready,count:current?.ready?current.files.size:0,partial:!!current?.partial};}
  async function connect(input){
    if(input?.authorized!==true)return {ok:false,reason:'authorization-required'};
    const base=baseAddress(input.url,allowLoopbackTest);
    if(!base)return {ok:false,reason:'invalid-address'};
    const user=typeof input.username==='string'?input.username:'',pass=typeof input.password==='string'?input.password:'';
    if(user.length>256||pass.length>1024||/[\r\n:]/.test(user)||/[\r\n]/.test(pass))return {ok:false,reason:'invalid-credentials'};
    disconnect();const n=epoch,s={base,auth:user||pass?'Basic '+Buffer.from(user+':'+pass,'utf8').toString('base64'):'',abort:new AbortController(),files:new Map(),ready:false,partial:false};
    current=s;
    const headers=(extra={})=>({...extra,...(s.auth?{Authorization:s.auth}:{})});
    s.headers=headers;
    const start=Date.now(),dirs=[{url:base,depth:0}],visited=new Set(),fileUrls=new Set();
    try{
      for(let pos=0;pos<dirs.length;pos++){
        if(!guard(s)||epoch!==n)return {ok:false,reason:'cancelled'};
        if(visited.size>=MAX_DIRS||s.files.size>=MAX_TRACKS||Date.now()-start>SCAN_MS){s.partial=true;break;}
        const {url,depth}=dirs[pos];if(visited.has(url.href))continue;visited.add(url.href);
        const signal=AbortSignal.any([s.abort.signal,AbortSignal.timeout(7000)]);
        let list;
        try{
          const res=await fetchImpl(url.href,{method:'PROPFIND',headers:headers({'Depth':'1','Content-Type':'application/xml;charset=utf-8','Accept':'application/xml,text/xml'}),body:PROPFIND,redirect:'error',cache:'no-store',signal});
          if(res.status!==207){await res.body?.cancel();if(pos===0)throw Error(res.status===401||res.status===403?'authentication-failed':'not-webdav');s.partial=true;continue;}
          list=parseListing(await readBounded(res,MAX_XML),base,url);
        }catch(e){if(pos===0)throw e;s.partial=true;continue;}
        if(!guard(s))return {ok:false,reason:'cancelled'};
        for(const row of list){
          if(row.isDir){if(depth<MAX_DEPTH&&dirs.length<MAX_DIRS*2)dirs.push({url:row.url,depth:depth+1});else s.partial=true;continue;}
          if(fileUrls.has(row.url.href))continue;if(s.files.size>=MAX_TRACKS){s.partial=true;break;}
          const id=makeId();if(!/^[a-f0-9]{32}$/.test(id)||s.files.has(id))throw Error('token-error');fileUrls.add(row.url.href);s.files.set(id,{...row,track:trackFrom(row,id)});
        }
      }
      if(!guard(s))return {ok:false,reason:'cancelled'};s.ready=true;return status();
    }catch(e){if(!guard(s))return {ok:false,reason:'cancelled'};disconnect();const reason=['authentication-failed','not-webdav','invalid-listing','listing-too-large'].includes(e?.message)?e.message:'connection-failed';return {ok:false,reason};}
  }
  function search(request){
    if(!current?.ready)return {ok:false,items:[],total:0,exactId:null};
    const q=norm(request?.query),a=norm(request?.artist),t=norm(request?.title);
    if(!q)return {ok:true,items:[],total:0,exactId:null};
    const scored=[];for(const {track} of current.files.values()){const title=norm(track.title),artist=norm(track.artist);if(a&&!artist.includes(a)||t&&!title.includes(t))continue;const exact=t?title===t&&(!a||artist===a):!a&&(title===q||artist+title===q||artist+'的'+title===q||title+artist===q);const score=exact?100:a||t?50:title.includes(q)?40:artist.includes(q)?30:(artist+title).includes(q)?20:0;if(score)scored.push({track,score});}
    scored.sort((a,b)=>b.score-a.score);const exact=scored.filter(x=>x.score===100);
    return {ok:true,items:scored.slice(0,80).map(x=>({...x.track})),total:scored.length,exactId:exact.length===1?exact[0].track.id:null};
  }
  function get(id){if(typeof id!=='string'||!/^linked-[a-f0-9]{32}$/.test(id))return null;const row=current?.ready?current.files.get(id.slice(7)):null;return row?{...row.track}:null;}
  function findLink(value){if(!current?.ready||typeof value!=='string'||value.length>1800)return null;let u;try{u=new URL(value.trim());}catch{return null;}if(u.origin!==current.base.origin||!u.pathname.startsWith(current.base.pathname)||u.username||u.password||u.search||u.hash)return null;for(const {url,track} of current.files.values())if(url.href===u.href)return {...track};return null;}
  async function serve(request){
    let u;try{u=new URL(request.url);}catch{return new Response('Invalid',{status:400});}
    const s=current,key=u.pathname.slice(1),row=s?.ready&&/^[a-f0-9]{32}$/.test(key)?s.files.get(key):null;
    if(!row||u.protocol!=='lumi:'||u.hostname!=='linked'||u.search||u.hash||!guard(s))return new Response('Source unavailable',{status:404});
    const method=request.method||'GET';if(!['GET','HEAD'].includes(method))return new Response('Not allowed',{status:405});
    const range=request.headers?.get('range');if(range&&(!/^bytes=(?:\d+-\d*|-\d+)$/.test(range)||range.length>40))return new Response('Range invalid',{status:416});
    try{
      const signal=AbortSignal.any([s.abort.signal,...(request.signal?[request.signal]:[])]),res=await fetchImpl(row.url.href,{method,headers:s.headers({'Accept':TYPES[row.ext],...(range?{Range:range}:{})}),cache:'no-store',redirect:'error',signal});
      if(!guard(s)||![200,206].includes(res.status)){await res.body?.cancel();return new Response('Source unavailable',{status:404});}
      const ct=(res.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
      if(ct&&!ct.startsWith('audio/')&&!['application/octet-stream','application/ogg','binary/octet-stream'].includes(ct)){await res.body?.cancel();return new Response('Not audio',{status:415});}
      const h={'Content-Type':TYPES[row.ext],'Cache-Control':'no-store','Access-Control-Allow-Origin':'*'};
      const size=res.headers.get('content-length'),cr=res.headers.get('content-range'),ar=res.headers.get('accept-ranges');
      if(size&&/^\d{1,16}$/.test(size))h['Content-Length']=size;
      if(res.status===206){if(!cr||!/^bytes \d+-\d+\/\d+$/.test(cr)){await res.body?.cancel();return new Response('Invalid range',{status:502});}h['Content-Range']=cr;h['Accept-Ranges']='bytes';}else if(ar==='bytes')h['Accept-Ranges']='bytes';
      return new Response(method==='HEAD'?null:res.body,{status:res.status,headers:h});
    }catch{return new Response('Source unavailable',{status:502});}
  }
  return Object.freeze({connect,disconnect,status,search,get,findLink,serve});
}
module.exports={createLinkedMusicLibrary,baseAddress,parseListing};
