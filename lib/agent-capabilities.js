'use strict';
const {normalizeRelative,safeBrowserUrl}=require('./agent-workspace');
const {formatLinks}=require('./agent-read-session');
const {validDraft}=require('./agent-workflow');
const {containsSecret}=require('./agent-memory');
const {parsePlayerQuery,formatPlayerQuery}=require('./agent-player-query');
const companion=require('./pet-companion');
const QUERIES=new Set(['current','next','queue-count','progress','volume','mode']);
const ACTIONS=new Set(['play','pause','next','prev','volume-set','volume-up','volume-down','focus-start','focus-stop']);
const APPS=new Map([['notepad','记事本'],['calculator','计算器']]);
const ok=message=>({status:'completed',message});
const fail=message=>({status:'failed',message});
const queryLabels={current:'当前歌曲',next:'下一首', 'queue-count':'队列数量',progress:'播放进度',volume:'当前音量',mode:'播放模式'};
const actionLabels={'play':'播放','pause':'暂停','next':'下一首','prev':'上一首','volume-set':'设置音量','volume-up':'提高音量','volume-down':'降低音量','focus-start':'开始专注','focus-stop':'结束专注'};
function userMentionedUrl(goal,url){
  return (String(goal).match(/https:\/\/[^\s；;，,。！？"'<>]+/gi)||[]).some(v=>safeBrowserUrl(v)===url);
}
function buildTools({workspace,playerRead,playerAction,computerStatus,openBrowser,openApp,readWeb,listWindows,memorySearch,matchWindow,runWindow,getUndoStore,readSession}){
  async function loadWeb(url,signal,linksOnly){
    readSession?.clearWeb();
    const r=await readWeb(url,signal);
    if(signal?.aborted)return {status:'cancelled',message:'网页读取已取消'};
    if(!r.ok)return fail('网页读取未完成：'+r.reason);
    readSession?.webRead(url,r);
    if(linksOnly)return ok(formatLinks(readSession?.get('web')));
    const links=readSession?.get('web')?.links?.length||0;
    return ok((r.title?r.title+'：':'')+r.text+(r.truncated?'…（文本预览）':'')+(links?'；发现 '+links+' 个 HTTPS 链接，输入「查看当前网页链接」。':''));
  }
  return [
    {name:'player-query',readOnly:true,validate:a=>QUERIES.has(a?.query)?{query:a.query}:null,describe:a=>'查询：'+queryLabels[a.query],run:async(a,c)=>{
      const r=await playerRead(a.query,c.signal);if(r?.status==='completed')return ok(formatPlayerQuery(a.query,r.data));if(r?.status==='cancelled')return {status:'cancelled',message:'查询已取消'};return {status:'failed',message:'播放器未返回有效状态',retryable:r?.reason==='timeout-unconfirmed'};
    }},
    {name:'player-action',readOnly:false,validate:a=>{
      if(!ACTIONS.has(a?.action))return null;
      if(a.action==='volume-set'&&(!Number.isFinite(a.args?.volume)||a.args.volume<0||a.args.volume>1))return null;
      if(a.action==='focus-start'&&(!Number.isInteger(a.args?.minutes)||a.args.minutes<1||a.args.minutes>180))return null;
      const v=companion.sanitizeAction(a.action,a.args);
      return v&&v.action===a.action?{action:v.action,args:v.args}:null;
    },describe:a=>actionLabels[a.action]+(a.action==='volume-set'?' '+Math.round(a.args.volume*100)+'%':a.action==='focus-start'?' '+a.args.minutes+' 分钟':''),
    run:async(a,c)=>{const r=await playerAction(a,c.signal);return {status:r?.status||'failed',message:r?.status==='completed'?'播放器已确认实际执行':r?.status==='dispatched'?'已发送，尚未确认':'执行失败或被阻止'};}},
    {name:'ensure-volume',readOnly:false,validate:a=>Number.isInteger(a?.percent)&&a.percent>=0&&a.percent<=100?{percent:a.percent}:null,
     describe:a=>'确保当前音量至少 '+a.percent+'%；先查询，不足时才设置，再验收实际音量',
     run:async(a,c)=>{
       const before=await playerRead('volume',c.signal);
       const value=before?.status==='completed'?before.data?.volume:null;
       if(!Number.isInteger(value)||value<0||value>100)return fail('无法确认当前音量，未修改');
       if(value>=a.percent)return ok('实际音量 '+value+'%，已达到目标，无需修改');
       if(c.signal?.aborted)return {status:'cancelled',message:'已取消，未执行音量修改'};
       const changed=await playerAction({action:'volume-set',args:{volume:a.percent/100}},c.signal);
       if(changed?.status!=='completed')return {status:changed?.status||'failed',message:'音量修改未确认，已停止'};
       const after=await playerRead('volume',c.signal);const final=after?.status==='completed'?after.data?.volume:null;
       return Number.isInteger(final)&&final>=a.percent?ok('从 '+value+'% 调整为实际 '+final+'%，目标达成'):fail('修改后无法确认目标达成');
     }},
    {name:'memory-search',readOnly:true,validate:a=>typeof a?.query==='string'&&a.query.trim()&&a.query.length<=80&&!/[\u0000-\u001f\u007f]/.test(a.query)?{query:a.query.trim()}:null,describe:a=>'本地检索已保存的记忆：'+a.query,
      run:a=>{const r=memorySearch(a.query);return r?.ok?ok(r.entries.map(e=>e.text).join('；')||'没有匹配的记忆'):fail('本地记忆无法检索');}},
    {name:'file-list',readOnly:true,validate:a=>{const relative=normalizeRelative(a?.relative,{allowRoot:true});return relative===null||!workspace.scope()?null:{relative,scope:workspace.scope()};},
      describe:a=>'列出已授权工作目录：'+a.scope+' / '+(a.relative||'根目录'),run:a=>{if(workspace.scope()!==a.scope)return fail('工作目录授权已变化');const r=workspace.list(a.relative);return r.ok?ok(r.items.map(x=>(x.kind==='directory'?'[目录] ':'[文件] ')+x.name).join('；')+(r.truncated?'；仅显示前部分':'')||'目录为空'):fail('无法读取；请先选择工作目录并检查相对路径');}},
    {name:'file-search',readOnly:true,validate:(a,c)=>{
      const query=typeof a?.query==='string'?a.query.trim():'',scope=workspace.scope();
      if(!scope||query.length<2||query.length>80||/[\u0000-\u001f\u007f]/.test(query)||containsSecret(query)||!c.goal.includes('搜索工作目录')||!c.goal.includes(query))return null;
      return {query,scope};
    },describe:a=>'在已授权工作目录内本地搜索文字「'+a.query+'」（txt/md，仅文件和行号，最多 60 个文件/2 层子目录）',
      run:a=>{if(workspace.scope()!==a.scope)return fail('工作目录授权已变化');readSession?.clearSearch();const r=workspace.search(a.query);if(!r.ok)return fail('不能搜索该目录或关键词');readSession?.fileSearch(a.scope,r);const result=r.matches.map((m,i)=>(i+1)+'. '+m.relative+'：第 '+m.lines.join('、')+' 行'+(m.total>m.lines.length?'（共 '+m.total+' 行）':'')).join('；');return ok((result||'未匹配到文本')+'。已尝试 '+r.scanned+' 个文本文件'+(r.skipped?'，跳过 '+r.skipped+' 项不可读取或不符合要求':'')+(r.truncated?'；达到扫描/结果/深度上限，并非完整搜索':'')+'。未返回文件原文。');}},    {name:'file-follow',readOnly:true,validate:(a,c)=>{
      const index=Number(a?.index),scope=workspace.scope(),token=typeof a?.token==='string'?a.token:null;
      if(!scope||!new RegExp('读取搜索结果\\s*'+index+'(?:\\s|$)').test(c.goal)||token&&!c.goal.includes(token))return null;
      const selected=readSession?.searchPick(scope,index,token);return selected?{index,scope,token:selected.token,relative:selected.relative}:null;
    },describe:a=>'读取搜索结果 '+a.index+'：'+a.relative+'（仅本地读取，单独确认）',
      run:a=>{
       if(workspace.scope()!==a.scope)return fail('工作目录授权已变化');
       const selected=readSession?.searchPick(a.scope,a.index,a.token);if(!selected||selected.relative!==a.relative)return fail('搜索结果已变化或过期，请重新搜索');
       readSession.clearFile();const r=workspace.read(a.relative);if(r.ok)readSession.fileRead({scope:a.scope,relative:a.relative,text:r.text});
       return r.ok?ok('文件内容（仅本地展示）：'+r.text.slice(0,2200)+(r.text.length>2200?'…（预览省略）':'')):fail('无法读取该文件');
      }},    {name:'file-read',readOnly:true,validate:a=>{const relative=normalizeRelative(a?.relative);return relative===null||!workspace.scope()?null:{relative,scope:workspace.scope()};},describe:a=>'本地读取文本文件：'+a.scope+' / '+a.relative,
      run:a=>{if(workspace.scope()!==a.scope)return fail('工作目录授权已变化');readSession?.clearFile();const r=workspace.read(a.relative);if(r.ok)readSession?.fileRead({scope:a.scope,relative:a.relative,text:r.text});return r.ok?ok('文件内容（仅本地展示）：'+r.text.slice(0,2200)+(r.text.length>2200?'…（内容预览省略）':'')):fail('无法读取；可能未授权、超出范围、敏感文件或内容超过限制');}},
    {name:'file-create',readOnly:false,validate:a=>{
      const relative=normalizeRelative(a?.relative),scope=workspace.scope(),content=a?.content;
      if(!scope||relative===null||!/\.(?:txt|md)$/i.test(relative)||!validDraft(content))return null;
      return {relative,scope,content};
    },describe:a=>'新建文本（不覆盖）：'+a.scope+' / '+a.relative+'；完整内容：'+JSON.stringify(a.content),
      run:a=>{if(workspace.scope()!==a.scope)return fail('工作目录授权已变化');readSession?.clearFile();const r=workspace.createText(a.relative,a.content);return r.ok?ok('已新建并读回确认 '+a.relative):fail(r.reason==='already-exists'?'同名文件已存在，未覆盖':'写入失败或未确认，不会自动重试');}},
    {name:'file-edit',readOnly:false,validate:a=>{
      if(!getUndoStore?.())return null;
      const r=workspace.prepareEdit(a?.relative,a?.mode,a?.before,a?.after);return r.ok?r:null;
    },describe:a=>'可撤销文本修改：'+a.scope+' / '+a.relative+'；'+(a.mode==='replace'?'唯一旧片段 '+JSON.stringify(a.preview.before)+' → '+JSON.stringify(a.preview.after):'追加 '+JSON.stringify(a.preview.after))+'；原 SHA256 '+a.expectedHash+'；新 SHA256 '+a.afterHash+'；原文将加密存于本机撤销区',
    run:async(a,c)=>{readSession?.clearFile();const r=await workspace.applyEdit(a,getUndoStore(),c.signal);return r.ok?ok('已安全替换并读回确认；撤销编号 '+r.undoId+(r.recordConfirmed?'':'（备份记录状态未确认）')):fail('文件未能确认修改：'+r.reason+(r.undoId?'；备份编号 '+r.undoId+'，请核对文件后再撤销':''));}},
    {name:'file-undo',readOnly:false,validate:a=>{const r=workspace.prepareUndo(a?.id,getUndoStore?.());return r.ok?r:null;},
      describe:a=>'撤销编号 '+a.id+'：'+a.scope+' / '+a.relative+'；仅在实际 SHA256 '+a.expectedHash+' 仍匹配时恢复 '+a.restoreHash,
      run:async(a,c)=>{readSession?.clearFile();const r=await workspace.applyUndo(a,getUndoStore(),c.signal);return r.ok?ok('原内容已恢复并读回确认'+(r.recordConfirmed?'':'；撤销记录状态未确认')):fail('未能撤销：'+r.reason);}},
    {name:'file-undo-list',readOnly:true,validate:()=>getUndoStore?.()?{}:null,describe:()=> '查看本机文件撤销记录（不解密原文）',run:()=>{const r=getUndoStore?.().list();return r?.ok?ok(r.entries.map(e=>e.id+' '+e.relative+' '+e.state).join('；')||'没有撤销记录'):fail('撤销记录不可用');}},
    {name:'file-undo-clear',readOnly:false,validate:(_a,c)=>c.goal.trim()==='清除文件撤销记录'&&getUndoStore?.()?{}:null,describe:()=> '清除全部本机加密原文备份；不修改工作目录文件，但将无法通过 Lumi 撤销此前修改',run:()=>getUndoStore?.().clear()?ok('撤销记录已清除'):fail('未能清除撤销记录')},
    {name:'web-read',readOnly:true,validate:(a,c)=>{const url=safeBrowserUrl(a?.url);return url&&userMentionedUrl(c.goal,url)?{url}:null;},describe:a=>'联网读取公开网页文本（无登录、无脚本）：'+a.url,run:async(a,c)=>loadWeb(a.url,c.signal,false)},
    {name:'web-links',readOnly:true,validate:(a,c)=>{const url=safeBrowserUrl(a?.url);return url&&userMentionedUrl(c.goal,url)?{url}:null;},describe:a=>'联网列出公开网页中的 HTTPS 链接：'+a.url,
      run:async(a,c)=>loadWeb(a.url,c.signal,true)},
    {name:'web-follow',readOnly:true,validate:(a,c)=>{
      const index=a?.index,selected=readSession?.link(index);
      return selected&&new RegExp('读取第\\s*'+index+'\\s*个网页链接').test(c.goal)?selected:null;
    },describe:a=>'联网读取你选中的第 '+a.index+' 个链接：'+a.url,
      run:async(a,c)=>{
        const current=readSession?.link(a.index,a.token);
        if(!current||current.url!==a.url||current.source!==a.source)return fail('网页链接列表已变更，请重新选择');
        return loadWeb(a.url,c.signal,false);
      }},

    {name:'window-list',readOnly:true,validate:a=>a&&typeof a==='object'&&!Array.isArray(a)?{}:null,describe:()=> '列出本机可观察窗口标题（仅本地，不截屏）',run:async()=>{
      const r=await listWindows();return r.ok?ok(r.windows.map(w=>w.name).join('；')||'没有可观察窗口'):fail('窗口列表不可用');
    }},
    ...['window-focus','window-controls'].map(name=>({
      name,readOnly:name==='window-controls',
      validate:(a,c)=>{
        const title=typeof a?.title==='string'?a.title.trim():'';
        if(!title||title.length>180||!String(c.goal).includes(title))return null;
        const target=matchWindow(title);return target?{id:target.id,title:target.name}:null;
      },
      describe:a=>(name==='window-focus'?'切换至已选窗口：':'仅读取已选窗口的按钮和菜单标题：')+a.title,
      run:async(a,c)=>{
        const r=await runWindow(name==='window-focus'?'focus':'inspect',a.id,c.signal);
        if(!r.ok)return name==='window-focus'&&r.reason==='foreground-not-confirmed'?{status:'dispatched',message:'请求切换窗口，但未确认它已置前'}:fail('所选窗口操作没有完成：'+r.reason);
        return ok(name==='window-focus'?'已核对窗口确实置于前台':r.controls.map(x=>x.kind+'：'+x.name+(x.enabled?'':'（不可用）')).join('；')||'没有找到可读取的控件标题');
      },
    })),
    {name:'computer-status',readOnly:true,validate:a=>a&&typeof a==='object'&&!Array.isArray(a)?{}:null,describe:()=> '读取本机基本状态（不读取屏幕或应用数据）',run:async()=>ok(await computerStatus())},
    {name:'browser-open',readOnly:false,validate:(a,c)=>{const url=safeBrowserUrl(a?.url);return url&&userMentionedUrl(c.goal,url)?{url}:null;},describe:a=>'在默认浏览器打开：'+a.url,
      run:async a=>{try{await openBrowser(a.url);return {status:'dispatched',message:'已交给默认浏览器，未确认网页加载'};}catch{return fail('浏览器打开失败');}}},
    {name:'app-open',readOnly:false,validate:a=>APPS.has(a?.app)?{app:a.app}:null,describe:a=>'打开本机'+APPS.get(a.app),
      run:async (a,c)=>{try{const result=await openApp(a.app,c.signal);if(['completed','failed','dispatched','cancelled'].includes(result?.status))return result;return {status:'dispatched',message:'已请求启动，未确认窗口是否打开'};}catch{return fail('应用启动失败');}}},
  ].map(tool=>{
    const scoped=['file-list','file-search','file-read','file-create','file-edit','file-undo','file-follow'].includes(tool.name);
    const selection=['web-follow','window-focus','window-controls'].includes(tool.name);
    if(!scoped&&!selection)return tool;
    return {...tool,preflight:a=>{
      const deny=message=>({ok:false,message});
      if(scoped&&workspace.scope()!==a.scope)return deny('工作目录授权已变化');
      if(['file-edit','file-undo'].includes(tool.name)&&!getUndoStore?.())return deny('撤销记录不可用');
      if(tool.name==='file-follow'){
        const current=readSession?.searchPick(a.scope,a.index,a.token);
        if(!current||current.relative!==a.relative)return deny('搜索结果已变化或过期，请重新搜索');
      }
      if(tool.name==='web-follow'){
        const current=readSession?.link(a.index,a.token);
        if(!current||current.url!==a.url||current.source!==a.source)return deny('网页链接列表已变更，请重新选择');
      }
      if(tool.name==='window-focus'||tool.name==='window-controls'){
        const target=matchWindow(a.title);
        if(!target||target.id!==a.id)return deny('所选窗口授权已变化或过期，请重新选择');
      }
      return {ok:true};
    }};
  });
}
function stripRequestPrefix(raw){return String(raw||'').trim().replace(/^(?:(?:请(?:你)?|麻烦(?:你)?|帮我|给我)\s*){1,3}/u,'');}
function localStep(raw){
  const t=stripRequestPrefix(raw).replace(/^(?:先|然后|接着|再)\s*/,'').replace(/[。！!]+$/,'');
  if(/^(?:不要|别|如果|假设|举例|如何|怎么|能否|是否)/u.test(t))return null;
  let m;
  if((m=t.match(/^读取搜索结果\s*(\d{1,2})(?:\s+([a-z0-9-]{1,80}))?$/i)))return {tool:'file-follow',args:{index:Number(m[1]),token:m[2]||null}};
  if((m=t.match(/^搜索工作目录[：:\s]+(.+)$/u)))return {tool:'file-search',args:{query:m[1].trim()}};
  if((m=t.match(/^查找记忆[：:]\s*(.+)$/)))return {tool:'memory-search',args:{query:m[1].trim()}};
  if(/^(?:查看|查询)?(?:电脑|本机)(?:基本)?状态$/.test(t))return {tool:'computer-status',args:{}};
  if((m=t.match(/^列出(?:工作目录|目录|文件)(?:[：:\s]+(.+))?$/)))return {tool:'file-list',args:{relative:m[1]?.trim()||''}};
  if((m=t.match(/^读取(?:文件|文本)[：:\s]+(.+)$/)))return {tool:'file-read',args:{relative:m[1].trim()}};
  if((m=t.match(/^追加(?:文本)?文件\s+([^：:]+)[：:]\s*(.+)$/)))return {tool:'file-edit',args:{relative:m[1].trim(),mode:'append',after:m[2]}};
  if((m=t.match(/^替换(?:文本)?文件\s+([^：:]+)[：:]\s*(.+?)\s*(?:=>|→)\s*(.+)$/)))return {tool:'file-edit',args:{relative:m[1].trim(),mode:'replace',before:m[2],after:m[3]}};
  if((m=t.match(/^撤销文件编辑\s+([a-f0-9-]{8,40})$/i)))return {tool:'file-undo',args:{id:m[1]}};
  if(t==='查看文件撤销记录')return {tool:'file-undo-list',args:{}};
  if(t==='清除文件撤销记录')return {tool:'file-undo-clear',args:{}};
  if((m=t.match(/^新建(?:文本)?文件\s+([^：:]+)[：:]\s*(.+)$/)))return {tool:'file-create',args:{relative:m[1].trim(),content:m[2]}};
  if((m=t.match(/^列出网页链接[：:\s]+(https:\/\/\S+)$/)))return {tool:'web-links',args:{url:m[1]}};
  if((m=t.match(/^读取第\s*(\d{1,2})\s*个网页链接$/)))return {tool:'web-follow',args:{index:Number(m[1])}};
  if((m=t.match(/^读取(?:公开)?网页[：:\s]+(https:\/\/\S+)$/)))return {tool:'web-read',args:{url:m[1]}};
  if((m=t.match(/^切换(?:至|到)窗口[：:\s]+(.+)$/)))return {tool:'window-focus',args:{title:m[1].trim()}};
  if((m=t.match(/^读取窗口控件[：:\s]+(.+)$/)))return {tool:'window-controls',args:{title:m[1].trim()}};
  if(/^(?:查看|列出)(?:可观察)?窗口(?:列表|标题)?$/.test(t))return {tool:'window-list',args:{}};
  if((m=t.match(/^打开(?:网页|网址|浏览器)[：:\s]+(https:\/\/\S+)$/)))return {tool:'browser-open',args:{url:m[1]}};
  if(/^(?:打开|启动)记事本$/.test(t))return {tool:'app-open',args:{app:'notepad'}};
  if(/^(?:打开|启动)计算器$/.test(t))return {tool:'app-open',args:{app:'calculator'}};
  if((m=t.match(/^(?:把)?音量(?:调到|设为|设置为|设置到|调为|调整到)\s*(\d{1,3})\s*%$/))&&Number(m[1])<=100)return {tool:'player-action',args:{action:'volume-set',args:{volume:Number(m[1])/100}}};
  if((m=t.match(/^确保(?:当前|现在)?音量至少\s*(\d{1,3})\s*%$/))&&Number(m[1])<=100)return {tool:'ensure-volume',args:{percent:Number(m[1])}};
  const query=parsePlayerQuery(t.replace(/^查询\s*/,''));
  if(query)return {tool:'player-query',args:{query}};
  const intent=companion.parseIntent(t);
  if(intent.kind==='action'&&ACTIONS.has(intent.action)&&!/(?:不要|别|能否|是否|可不可以|如果|假设)/.test(t))return {tool:'player-action',args:{action:intent.action,args:intent.args}};
  return null;
}
function localPlan(goal){
  const raw=stripRequestPrefix(goal);
  if(raw.startsWith('搜索工作目录'))return [{tool:'file-search',args:{query:raw.replace(/^搜索工作目录[：:\s]*/u,'').trim()}}];
  const parts=raw.split(/[；;\n]+|[，,]\s*(?:然后|接着|再|最后)|(?:然后|接着|最后)/u).map(x=>x.trim()).filter(Boolean);
  if(parts.length<1||parts.length>6)return null;
  const steps=parts.map(localStep);
  return steps.every(Boolean)?steps:null;
}
function directGoal(input){
  const original=String(input).trim(),t=stripRequestPrefix(original);
  if(/^(?:不要|别|如果|假设|举例|如何|怎么|能否|是否)/u.test(t))return null;
  if(t.startsWith('搜索工作目录')||/^读取搜索结果\s*\d/u.test(t))return original;
  // Natural sequential requests are still proposals, never direct action dispatch.
  if(!/^(?:新建|追加|替换)(?:文本)?文件/u.test(t)&&/[；;\n]|[，,]\s*(?:然后|接着|再|最后)|(?:然后|接着|最后)/u.test(t)&&localPlan(t)?.length>1)return original;
  if(/^(?:确保(?:当前|现在)?音量至少|先.+(?:然后|接着|，再)|(?:列出(?:工作目录|目录|文件)(?:[：:\s]|$)|读取(?:文件|文本)[：:\s]|新建(?:文本)?文件\s|追加(?:文本)?文件\s|替换(?:文本)?文件\s|撤销文件编辑\s|(?:查看|清除)文件撤销记录$|列出网页链接[：:\s]|读取第\s*\d{1,2}\s*个网页链接$|读取(?:公开)?网页[：:\s]|切换(?:至|到)窗口[：:\s]|读取窗口控件[：:\s]|(?:查看|列出)(?:可观察)?窗口(?:列表|标题)?$|(?:打开|启动)(?:记事本|计算器)$|打开(?:网页|网址|浏览器)[：:\s]|(?:查看|查询)?(?:电脑|本机)(?:基本)?状态$))/.test(t))return original;
  return null;
}
const MODEL_SCHEMA='{"steps":[{"tool":"ensure-volume","args":{"percent":70}},{"tool":"player-query","args":{"query":"volume"}},{"tool":"player-action","args":{"action":"volume-set","args":{"volume":0.6}}},{"tool":"file-list","args":{"relative":""}},{"tool":"file-search","args":{"query":"用户原文关键词"}},{"tool":"file-read","args":{"relative":"note.txt"}},{"tool":"file-create","args":{"relative":"note.txt","content":"完整内容"}},{"tool":"file-edit","args":{"relative":"note.txt","mode":"append","after":"新增内容"}},{"tool":"file-edit","args":{"relative":"note.txt","mode":"replace","before":"唯一旧内容","after":"新内容"}},{"tool":"file-undo","args":{"id":"撤销编号"}},{"tool":"web-read","args":{"url":"https://example.com/"}},{"tool":"web-links","args":{"url":"https://example.com/"}},{"tool":"web-follow","args":{"index":1}},{"tool":"window-list","args":{}},{"tool":"window-controls","args":{"title":"窗口标题"}},{"tool":"window-focus","args":{"title":"窗口标题"}},{"tool":"memory-search","args":{"query":"项目"}},{"tool":"computer-status","args":{}},{"tool":"browser-open","args":{"url":"https://example.com/"}},{"tool":"app-open","args":{"app":"notepad"}}]}';
module.exports={buildTools,localPlan,directGoal,MODEL_SCHEMA};