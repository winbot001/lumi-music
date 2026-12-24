'use strict';
const crypto=require('node:crypto');
const {safeBrowserUrl}=require('./agent-workspace');
const TTL=10*60*1000;
function createReadSession({now=Date.now,makeId=()=>crypto.randomUUID()}={}){
 let file=null,web=null,search=null;
 function fresh(r){return r&&now()<r.expiresAt?r:null;}
 function fileRead({scope,relative,text}){
  if(typeof scope!=='string'||typeof relative!=='string'||typeof text!=='string')return false;
  file={kind:'file',token:String(makeId()),scope,relative,label:scope+' / '+relative,text:text.slice(0,1800),truncated:text.length>1800,expiresAt:now()+TTL};return true;
 }
 function webRead(url,result){
  const normalized=safeBrowserUrl(url);if(!normalized||!result?.ok||typeof result.text!=='string')return false;
  const urls=new Set(),links=[];
  for(const link of result.links||[]){
   const href=safeBrowserUrl(link?.url);if(!href||urls.has(href)||href===normalized)continue;
   urls.add(href);links.push({url:href,label:String(link.label||href).replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,120)});if(links.length>=12)break;
  }
  web={kind:'web',token:String(makeId()),url:normalized,label:(result.title||'公开网页').slice(0,160)+' · '+normalized,text:result.text.slice(0,1800),truncated:!!result.truncated||result.text.length>1800,links,expiresAt:now()+TTL};return true;
 }
 function fileSearch(scope,result){
  if(typeof scope!=='string'||!result?.ok||!Array.isArray(result.matches))return false;
  search={scope,token:String(makeId()),matches:result.matches.slice(0,10).map(m=>({relative:m.relative,lines:[...m.lines],total:m.total})),expiresAt:now()+TTL,truncated:!!result.truncated};return true;
 }
 function getSearch(scope){const r=fresh(search);return r&&r.scope===scope?{...r,matches:r.matches.map(m=>({...m,lines:[...m.lines]}))}:null;}
 function searchPick(scope,index,token=null){const r=getSearch(scope);if(!r||token&&r.token!==token||!Number.isInteger(index)||index<1||index>r.matches.length)return null;return {...r.matches[index-1],scope,token:r.token,index};}
 function clearSearch(){search=null;}
 function get(kind){const r=fresh(kind==='file'?file:kind==='web'?web:null);return r?{...r,...(r.links?{links:r.links.map(l=>({...l}))}:{})}:null;}
 function link(index,token=null){const r=get('web');if(!r||token&&r.token!==token||!Number.isInteger(index)||index<1||index>r.links.length)return null;return {...r.links[index-1],index,token:r.token,source:r.url};}
 function clearFile(){file=null;}
 function clearWeb(){web=null;}
 function clear(){file=null;web=null;search=null;}
 return Object.freeze({fileRead,webRead,fileSearch,getSearch,searchPick,clearSearch,get,link,clearFile,clearWeb,clear});
}
function formatLinks(r){
 if(!r)return '没有新鲜的公开网页记录，请先读取一个网页。';
 if(!r.links.length)return '来自 '+r.url+'；未找到可安全读取的 HTTPS 链接。';
 const lines=['来自 '+r.url];let shown=0;
 for(const [i,l] of r.links.entries()){
   const line=(i+1)+'. '+l.label+' → '+l.url;
   if(lines.join('\n').length+line.length>2000)break;
   lines.push(line);shown++;
 }
 if(shown<r.links.length)lines.push('仅展示前 '+shown+' 个，共 '+r.links.length+' 个；下一步会展示完整地址。');
 lines.push('输入「读取第 N 个网页链接」预览确切目标；确认后才联网。');
 return lines.join('\n');
}
module.exports={createReadSession,formatLinks};
