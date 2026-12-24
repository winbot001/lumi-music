'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const LIMIT = 50;
const MAX_TEXT = 160;
const VERSION = 1, MAX_FORGOTTEN = 256;
// Local-only salted comparisons; no deleted text is stored or exported.
// If the bounded history fills, bulk imports fail closed while explicit
// remember/forget commands still work. A fresh profile cannot infer deletions.
function validImportGuard(g){
  return g&&typeof g==='object'&&Object.keys(g).every(k=>['salt','overflow','fingerprints'].includes(k))&&typeof g.salt==='string'&&/^[a-f0-9]{64}$/.test(g.salt)&&typeof g.overflow==='boolean'&&Array.isArray(g.fingerprints)&&g.fingerprints.length<=MAX_FORGOTTEN&&g.fingerprints.every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x))&&new Set(g.fingerprints).size===g.fingerprints.length;
}
function fingerprint(guard,text){return crypto.createHmac('sha256',guard.salt).update(text,'utf8').digest('hex');}

function cleanText(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}
function containsSecret(value) {
  // This local feature is for ordinary preferences/facts, never credentials.
  return /(?:密码|验证码|口令|令牌|密钥|token|password|passcode|api[ _-]*key|secret|sk-[a-z0-9_-]{8,}|银行卡|信用卡号|身份证号)/i.test(value)
    || /(?:\d[ -]?){13,19}/.test(value);
}
function parseMemoryCommand(raw) {
  if (typeof raw !== 'string') return null;
  const input = raw.normalize('NFKC').trim().replace(/^(?:Lumi|小露)[，,\s]*/i, '');
  if (/^(?:你(?:都)?记住了什么|你记得什么|查看记忆|我的长期记忆|列出记忆)[?？。!！]?$/i.test(input)) return { kind: 'list' };
  const remember = /^(?:请\s*|帮我\s*)?记住(?:一下)?[：:，,\s]*(.+)$/i.exec(input);
  if (remember) return { kind: 'remember', text: cleanText(remember[1]).replace(/[。！!]+$/g, '') };
  const forget = /^(?:请\s*|帮我\s*)?忘记[：:，,\s]*(.+)$/i.exec(input);
  if (forget) return { kind: 'forget', text: cleanText(forget[1]).replace(/[。！!]+$/g, '') };
  return null;
}
function sanitizeEntry(raw) {
  if (!raw || typeof raw.id !== 'string' || !/^[\w-]{1,80}$/.test(raw.id)) return null;
  const text = cleanText(raw.text);
  if (!text || text.length > MAX_TEXT || containsSecret(text)) return null;
  return { id: raw.id, text, kind: raw.kind === 'preference' ? 'preference' : 'fact',
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : 0 };
}
class AgentMemory {
  constructor({ dir, now = Date.now, makeId = crypto.randomUUID } = {}) {
    if (!dir) throw new TypeError('memory dir required');
    this.dir = dir;
    this.file = path.join(dir, 'agent-memory.json');
    this.now = now;
    this.makeId = makeId;
    this.entries = [];
    this.error = '';
    this.importGuard = null;
    this.load();
  }

  load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8').replace(/^\uFEFF/, ''));
      if (data?.version !== VERSION || !Array.isArray(data.entries)) throw new Error('invalid memory version');
      if(data.importGuard!==undefined&&!validImportGuard(data.importGuard))throw Error('invalid import guard');
      this.importGuard=data.importGuard||null;
      const seen = new Set();
      this.entries = data.entries.map(sanitizeEntry).filter((entry) => {
        if (!entry || seen.has(entry.id)) return false;
        seen.add(entry.id); return true;
      }).slice(0, LIMIT);
      this.error = '';
    } catch (error) {
      if (error?.code !== 'ENOENT') this.error = 'unreadable';
      this.entries = [];
    }
  }

  search(query) {
    const text=cleanText(query);
    if(this.error||!text||text.length>80||containsSecret(text))return {ok:false,reason:'invalid-query',entries:[]};
    const terms=text.toLowerCase().split(/[\s,，;；、]+/).filter(Boolean).slice(0,6);
    const scored=this.entries.map(e=>({entry:e,score:terms.reduce((n,t)=>n+(e.text.toLowerCase().includes(t)?1:0),0)})).filter(x=>x.score>0).sort((a,b)=>b.score-a.score||b.entry.createdAt-a.entry.createdAt).slice(0,8);
    return {ok:true,entries:scored.map(x=>({...x.entry}))};
  }

  list() { return { ok: !this.error, reason: this.error || 'ok', entries: this.entries.map(e => ({ ...e })) }; }

  importState(){
    return {blocked:!!this.error||this.importGuard?.overflow===true,token:crypto.createHash('sha256').update(JSON.stringify(this.importGuard)).digest('hex')};
  }

  isForgotten(value){
    const g=this.importGuard;return !!g&&g.fingerprints.includes(fingerprint(g,cleanText(value)));
  }

  write(entries,importGuard=this.importGuard) {
    if (this.error) return false; // Never overwrite an unreadable existing memory.
    const pendingPath = this.file + '.tmp-' + crypto.randomUUID();
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(pendingPath, JSON.stringify({ version: VERSION, entries, ...(importGuard?{importGuard}:{}) }, null, 2), 'utf8');
      fs.renameSync(pendingPath, this.file);
      this.entries = entries;this.importGuard=importGuard;
      return true;
    } catch {
      try { fs.unlinkSync(pendingPath); } catch {}
      return false;
    }
  }

  remember(value) {
    if (this.error) return { ok: false, reason: this.error };
    const text = cleanText(value);
    if (!text || text.length > MAX_TEXT) return { ok: false, reason: 'invalid-length' };
    if (containsSecret(text)) return { ok: false, reason: 'sensitive' };
    const duplicate = this.entries.find(e => e.text === text);
    if (duplicate) return { ok: true, reason: 'already-remembered', entry: { ...duplicate } };
    if (this.entries.length >= LIMIT) return { ok: false, reason: 'capacity' };
    const entry = { id: this.makeId(), text, kind: /我(?:很)?(?:喜欢|偏好|爱听|不喜欢|不爱)/.test(text) ? 'preference' : 'fact', createdAt: this.now() };
    if (!sanitizeEntry(entry)) return { ok: false, reason: 'invalid-entry' };
    const g=this.importGuard,guard=g&&this.isForgotten(text)?{...g,fingerprints:g.fingerprints.filter(x=>x!==fingerprint(g,text))}:g;
    if (!this.write([...this.entries, entry],guard)) return { ok: false, reason: 'save-failed' };
    return { ok: true, reason: 'saved', entry: { ...entry } };
  }

  // A correction is a new revision identity. The old ID never represents
  // the new text; callers holding an earlier preview cannot replay it.
  replace(id,expectedText,value) {
    if(this.error)return {ok:false,reason:this.error};
    const old=this.entries.find(e=>e.id===id);
    if(!old||typeof expectedText!=='string'||old.text!==expectedText)return {ok:false,reason:'memory-changed'};
    const text=cleanText(value);
    if(!text||text.length>MAX_TEXT)return {ok:false,reason:'invalid-length'};
    if(containsSecret(text))return {ok:false,reason:'sensitive'};
    if(text===old.text)return {ok:true,reason:'unchanged',entry:{...old}};
    if(this.entries.some(e=>e.text===text))return {ok:false,reason:'duplicate'};
    const entry={id:this.makeId(),text,kind:/我(?:平时|通常|一直|长期)?(?:很|更)?(?:喜欢|偏好|习惯|爱听|不喜欢|不爱|讨厌)/.test(text)?'preference':'fact',createdAt:this.now()};
    if(!sanitizeEntry(entry)||this.entries.some(e=>e.id===entry.id))return {ok:false,reason:'invalid-entry'};
    const g=this.importGuard||{salt:crypto.randomBytes(32).toString('hex'),fingerprints:[],overflow:false};
    // Explicit correction may reintroduce a formerly deleted exact text.
    // Remove that fingerprint before adding the newly superseded one.
    const oldFp=fingerprint(g,old.text),newFp=fingerprint(g,text);
    const fingerprints=g.fingerprints.filter(fp=>fp!==newFp);
    let overflow=g.overflow;
    if(!fingerprints.includes(oldFp)){if(fingerprints.length>=MAX_FORGOTTEN)overflow=true;else fingerprints.push(oldFp);}
    const guard={...g,overflow,fingerprints};
    if(!this.write(this.entries.map(e=>e.id===id?entry:e),guard))return {ok:false,reason:'save-failed'};
    return {ok:true,reason:'updated',entry:{...entry}};
  }

  importBatch(texts) {
    if(this.importState().blocked||!Array.isArray(texts)||!texts.length||this.entries.length+texts.length>LIMIT)return {ok:false,reason:'capacity-or-unavailable'};
    const known=new Set(this.entries.map(e=>e.text)),ids=new Set(this.entries.map(e=>e.id)),added=[];
    for(const value of texts){
      const text=cleanText(value);
      if(!text||text!==value||text.length>MAX_TEXT||containsSecret(text)||known.has(text)||this.isForgotten(text))return {ok:false,reason:'invalid-or-duplicate'};
      const entry={id:this.makeId(),text,kind:/我(?:很)?(?:喜欢|偏好|习惯|不喜欢|讨厌)/.test(text)?'preference':'fact',createdAt:this.now()};
      if(!sanitizeEntry(entry)||ids.has(entry.id))return {ok:false,reason:'invalid-entry'};
      known.add(text);ids.add(entry.id);added.push(entry);
    }
    return this.write([...this.entries,...added])?{ok:true,count:added.length}:{ok:false,reason:'save-failed'};
  }
  forgetId(id) {
    if (this.error) return { ok: false, reason: this.error };
    const entry = this.entries.find(e => e.id === id);
    if (!entry) return { ok: false, reason: 'not-found' };
    const g=this.importGuard||{salt:crypto.randomBytes(32).toString('hex'),fingerprints:[],overflow:false};
    const fp=fingerprint(g,entry.text);
    const guard=g.fingerprints.includes(fp)?g:g.fingerprints.length>=MAX_FORGOTTEN?{...g,overflow:true}:{...g,fingerprints:[...g.fingerprints,fp]};
    return this.write(this.entries.filter(e => e.id !== id),guard)
      ? { ok: true, reason: 'forgotten', entry: { ...entry } }
      : { ok: false, reason: 'save-failed' };
  }

  forgetText(value) {
    const text = cleanText(value);
    const entry = this.entries.find(e => e.text === text);
    return entry ? this.forgetId(entry.id) : { ok: false, reason: 'not-found' };
  }
}

function formatMemoryResult(command, result) {
  if (!result?.ok) return ({
    sensitive: '这像是密码、密钥或其他敏感信息，我不会将它保存为长期记忆。',
    capacity: '长期记忆已满，请在设置中删除不需要的记录后再试。',
    'not-found': '没有找到完全一致的记忆。你可以在设置中查看并删除对应记录。',
    'invalid-length': '这条记忆为空或超过 160 字，请精简后再试。',
    unreadable: '长期记忆文件无法读取，我保留了原文件，暂不覆盖。',
  })[result?.reason] || '这次没有完成记忆操作，请稍后重试。';
  if (command.kind === 'remember') return '我已经在本地记下：' + result.entry.text + '。你可以随时查看或删除。';
  if (command.kind === 'forget') return '已从本地长期记忆中删除这条记录。旧备份不会恢复本机已忘记的相同文本；如需恢复，请明确说「记住」。';
  if (!result.entries.length) return '我还没有你明确保存的长期记忆。你可以说“记住我喜欢爵士乐”。';
  return '目前记住了 ' + result.entries.length + ' 条：\n' + result.entries.map((e, i) => (i + 1) + '. ' + e.text).join('\n');
}

module.exports = { AgentMemory, parseMemoryCommand, containsSecret, cleanText, formatMemoryResult, LIMIT, MAX_TEXT };
