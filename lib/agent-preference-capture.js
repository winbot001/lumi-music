'use strict';
const {cleanText,containsSecret}=require('./agent-memory');
const crypto=require('node:crypto');
const DOMAINS=[
 {key:'volume',label:'音量',pattern:/音量|响度|声音大小/u},
 {key:'focus',label:'专注时长',pattern:/专注|番茄钟/u},
 {key:'music',label:'音乐偏好',pattern:/音乐|歌曲|曲风|歌单|爵士|古典|摇滚|流行乐|轻音乐|说唱|民谣/u},
 {key:'reply',label:'对话偏好',pattern:/回答|回复|对话|聊天|简洁|详细|中文|英文/u}
];
const findDomain=text=>DOMAINS.find(d=>d.pattern.test(text));
function preference(raw){
 if(typeof raw!=='string'||raw.length>100||/[\r\n]/u.test(raw))return null;
 const text=cleanText(raw).replace(/[。！!]$/u,'');
 if(text.length<4||text.length>80||containsSecret(text)||/[，,；;。!?？！:："'“”<>@\\/]/u.test(text)||/但是|然而|同时|并且|而且|如果|假设|例如|不是|手机号|联系方式|住址|地址|账号|身份|工资|收入|药物|病情|银行卡|什么|多少|哪种|哪个|为什么|怎么|吗$|呢$/u.test(text))return null;
 if(!/^(?:我(?:平时|通常|长期|一直)?(?:更|很)?(?:喜欢|偏好|习惯|爱听|不喜欢)|我的(?:常用|偏好))/u.test(text))return null;
 const domain=findDomain(text);return domain?{text,domain:domain.key}:null;
}
function recall(raw){
 if(typeof raw!=='string'||raw.length>80||containsSecret(raw))return null;
 const text=cleanText(raw).replace(/[？?。]$/u,'');
 if(!/^(?:你(?:还)?记得我|我之前|我的).*(?:喜欢|偏好|习惯|常用|一般|通常|记忆)/u.test(text))return null;
 if(!/(?:什么|哪种|哪个|多少|吗|是啥|是怎样)/u.test(text))return null;
 return findDomain(text)||null;
}
function createPreferenceCapture({getMemory,now=Date.now,makeId=()=>crypto.randomUUID().slice(0,12)}={}){
 let pending=null;
 const clear=()=>{pending=null;};
 function handle(raw){
  const memory=getMemory?.();
  const match=String(raw).trim().match(/^确认偏好\s+([a-z0-9-]{1,40})$/i);
  if(match){
   const p=pending;clear();
   if(!p||p.id!==match[1]||now()>=p.expiresAt)return {reply:'这条偏好确认已过期，未保存。'};
   const result=memory?.remember(p.text);
   return result?.ok?{reply:'记住了：'+p.text+'。只保存在本机。',changed:true}:{reply:'没能保存这条偏好，请到记忆设置检查。'};
  }
  clear();
  const domain=recall(raw);
  if(domain){
   const list=memory?.list();
   if(!list?.ok)return {reply:'本地长期记忆暂不可用。'};
   const entries=list.entries.filter(e=>domain.pattern.test(e.text)&&!containsSecret(e.text)).slice(-5);
   return {reply:entries.length?'我在本地记得这些'+domain.label+'：\n'+entries.map(e=>'- '+e.text).join('\n'):'我暂时没保存过相关的'+domain.label+'。'};
  }
  const p=preference(raw);
  if(!p)return null;
  const list=memory?.list();
  if(!list?.ok)return {reply:'了解了。现在本地记忆暂不可用。'};
  if(list.entries.some(e=>e.text===p.text))return {reply:'我记得这条偏好，已经保存在本机了。'};
  if(memory.isForgotten?.(p.text)||list.entries.length>=50)return {reply:'了解了。如需长期保存，可以明确说「记住」。'};
  const id=String(makeId());if(!/^[a-z0-9-]{1,40}$/i.test(id))return {reply:'了解了。'};
  pending={id,text:p.text,expiresAt:now()+5*60*1000};
  return {reply:'了解了。这可以作为你的长期偏好，只在你确认后保存在本机。',proposal:{id,text:p.text}};
 }
 return Object.freeze({handle,clear});
}
module.exports={preference,recall,createPreferenceCapture};
