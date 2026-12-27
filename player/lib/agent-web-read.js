'use strict';
// Explicit visible-URL public text inspection; no cookies, credentials,
// redirects, JS, audio/video downloads or private-network access.
const dns=require('node:dns/promises'),https=require('node:https'),net=require('node:net');
const {safeBrowserUrl}=require('./agent-workspace');
const MAX_BYTES=65536;
function publicIPv4(ip){
 if(net.isIP(ip)!==4)return false;
 const [a,b,c]=ip.split('.').map(Number);
 if(a===0||a===10||a===127||a>=224||a===100&&b>=64&&b<=127||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===168||b===0||b===88&&c===99)||a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113)return false;
 return true;
}
function cleanText(raw){
 return raw.replace(/<!--[\s\S]*?-->/g,' ').replace(/<(?:script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/(?:script|style|noscript|template|svg)\s*>/gi,' ').replace(/<[^>]{0,1000}>/g,' ').replace(/&nbsp;|&#160;/gi,' ').replace(/&amp;/gi,'&').replace(/&lt;/gi,'<').replace(/&gt;/gi,'>').replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/\s+/g,' ').trim();
}
function extractLinks(raw,base){
 if(!base)return [];
 const html=raw.replace(/<!--[\s\S]*?-->/g,' ').replace(/<(?:script|style|noscript|template)\b[^>]*>[\s\S]*?<\/(?:script|style|noscript|template)\s*>/gi,' ');
 const rows=[],seen=new Set();
 for(const m of html.matchAll(/<a\b([^>]{0,1800})>([\s\S]{0,1500}?)<\/a\s*>/gi)){
   const attr=m[1].match(/(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
   if(!attr)continue;
   const rawHref=(attr[1]??attr[2]??attr[3]??'').trim().replace(/&amp;/gi,'&');
   if(!rawHref||rawHref.startsWith('#')||rawHref.length>1000)continue;
   let href;
   try{href=safeBrowserUrl(new URL(rawHref,base).href);}catch{continue;}
   if(!href||seen.has(href)||href===base)continue;
   const u=new URL(href);
   if((u.port&&u.port!=='443')||/\.(?:internal|local|localhost|onion|test|invalid)$/i.test(u.hostname))continue;
   seen.add(href);rows.push({url:href,label:cleanText(m[2]).slice(0,120)||href.slice(0,120)});
   if(rows.length>=12)break;
 }
 return rows;
}

function previewText(buffer,contentType,base){
 let charset=(contentType.match(/charset\s*=\s*["']?([\w-]+)/i)||[])[1]||'utf-8';
 if(!['utf-8','utf8','gb18030','gbk','gb2312','windows-1252','iso-8859-1'].includes(charset.toLowerCase()))charset='utf-8';
 let raw;try{raw=new TextDecoder(charset).decode(buffer);}catch{raw=buffer.toString('utf8');}
 if(raw.includes('\0')||!raw.trim())return null;
 const html=/text\/html|application\/xhtml\+xml/i.test(contentType);
 const title=html?cleanText((raw.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)||[])[1]||''):'';
 const body=html?cleanText(raw):raw.replace(/[\u0000-\u001f\u007f]/g,' ').trim();
 return body?{title:title.slice(0,160),text:body.slice(0,1800),truncated:body.length>1800,links:html?extractLinks(raw,base):[]}:null;
}
async function readPublicPage(raw,{signal,lookup=dns.lookup,request=https.request,timeoutMs=8000}={}){
 const safe=safeBrowserUrl(raw);if(!safe)return {ok:false,reason:'invalid-url'};
 const u=new URL(safe);
 if((u.port&&u.port!=='443')||/\.(?:internal|local|localhost|onion|test|invalid)$/i.test(u.hostname))return {ok:false,reason:'non-public-url'};
 if(signal?.aborted)return {ok:false,reason:'aborted'};
 let addresses;
 let dnsTimer;const deadline=new Promise((_,reject)=>{dnsTimer=setTimeout(()=>reject(Error('dns-timeout')),timeoutMs);dnsTimer.unref?.();});
 try{addresses=await Promise.race([lookup(u.hostname,{family:4,all:true}),deadline]);}catch{return {ok:false,reason:'dns-unavailable'};}finally{clearTimeout(dnsTimer);}
 if(signal?.aborted)return {ok:false,reason:'aborted'};
 if(!Array.isArray(addresses)||!addresses.length||addresses.some(x=>!publicIPv4(x.address)))return {ok:false,reason:'non-public-address'};
 const address=addresses[0].address;
 return new Promise(resolve=>{
   let req=null,res=null,finished=false,timer=null,bytes=0,chunks=[];
   const finish=result=>{if(finished)return;finished=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);try{res?.destroy();}catch{}try{req?.destroy();}catch{}resolve(result);};
   const abort=()=>finish({ok:false,reason:'aborted'});
   signal?.addEventListener('abort',abort,{once:true});
   timer=setTimeout(()=>finish({ok:false,reason:'timeout'}),timeoutMs);timer.unref?.();
   if(signal?.aborted){abort();return;}
   function receive(response){
     res=response;
     const status=Number(res.statusCode),ct=String(res.headers?.['content-type']||''),enc=String(res.headers?.['content-encoding']||'identity');
     if(status<200||status>=300){finish({ok:false,reason:status>=300&&status<400?'redirect-not-followed':'http-error',status});return;}
     if(!/^(?:text\/(?:html|plain)|application\/xhtml\+xml)(?:;|$)/i.test(ct)||enc.toLowerCase()!=='identity'){finish({ok:false,reason:'not-text'});return;}
     function complete(capped){const p=previewText(Buffer.concat(chunks,bytes),ct,u.href);finish(p?{ok:true,...p,truncated:p.truncated||capped}: {ok:false,reason:'no-text'});}
     res.on('data',chunk=>{if(finished)return;const b=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);const part=b.subarray(0,MAX_BYTES-bytes);chunks.push(part);bytes+=part.length;if(bytes>=MAX_BYTES)complete(true);});
     res.on('end',()=>complete(false));res.on('error',()=>finish({ok:false,reason:'read-failed'}));res.on('aborted',()=>finish({ok:false,reason:'read-failed'}));
   }
   try{
     req=request({protocol:'https:',hostname:u.hostname,port:443,servername:u.hostname,path:u.pathname+u.search,method:'GET',agent:false,family:4,autoSelectFamily:false,
       // Pin the connection to the validated IPv4 result rather than resolving again.
       lookup:(_host,opts,cb)=>opts?.all?cb(null,[{address,family:4}]):cb(null,address,4),
       headers:{Accept:'text/html,text/plain,application/xhtml+xml','Accept-Encoding':'identity','User-Agent':'LumiAgent/2.1 public-text-reader','Connection':'close'}},receive);
     req.on('error',()=>finish({ok:false,reason:'network-failed'}));req.end();
   }catch{finish({ok:false,reason:'network-failed'});}
 });
}
module.exports={publicIPv4,previewText,extractLinks,readPublicPage};
