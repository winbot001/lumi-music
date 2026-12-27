'use strict';

// Plans are proposals, never authority. Only an explicit local confirmation can
// execute validated calls. Tool results never become new instructions.
const MAX_STEPS=6, MAX_REPLY=2500;
const STATUSES=new Set(['completed','failed','blocked','dispatched','cancelled']);
const clean=(v,n=180)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,n):'';
const clone=value=>JSON.parse(JSON.stringify(value));
function parsePlanControl(raw) {
  if(typeof raw!=='string')return null;
  const t=raw.trim();
  const naturalMemory=t.replace(/^(?:(?:请(?:你)?|帮我|麻烦(?:你)?)\s*){1,3}/u,'').match(/^(?:按(?:照)?我(?:的|喜欢的|偏好的)?|使用我(?:的|喜欢的|偏好的)?)(?:常用|偏好)?音量(?:设置|调整|调一下)[。！!]?$/u);
  if(naturalMemory)return {kind:'memory-propose',goal:'按我喜欢的音量设置'};
  const memory=t.match(/^用记忆规划[：:]\s*(.{1,500})$/su);
  if(memory)return {kind:'memory-propose',goal:memory[1].trim()};
  if(t.startsWith('用记忆规划'))return {kind:'memory-propose',goal:''};
  let m=t.match(/^(?:规划任务|制定计划|计划执行|计划)[：:]\s*(.{1,1200})$/su);
  if(m)return {kind:'propose',goal:m[1].trim()};
  m=t.match(/^确认计划(?:\s+([a-z0-9-]{1,40}))?[。！!]?$/i);
  if(m)return {kind:'confirm',id:m[1]||null};
  m=t.match(/^移除计划\s+([a-z0-9-]{1,40})\s+第\s*([1-6])\s*步[。！!]?$/i);
  if(m)return {kind:'remove-step',id:m[1],index:Number(m[2])-1};
  if(/^取消计划[。！!]?$/u.test(t))return {kind:'cancel'};
  if(/^查看计划[。！!]?$/u.test(t))return {kind:'status'};
  m=t.match(/^查看计划\s+([a-z0-9-]{1,40})[。！!]?$/i);if(m)return {kind:'status',id:m[1]};
  m=t.match(/^恢复中断计划\s+([a-z0-9-]{1,40})$/i);if(m)return {kind:'recover-journal',id:m[1]};
  if(/^继续计划[。！!]?$/u.test(t))return {kind:'resume'};
  if(/^重新预览暂存任务[。！!]?$/u.test(t))return {kind:'restore-chat-draft'};
  if(/^查看执行记录[。！!]?$/u.test(t))return {kind:'journal'};
  if(/^清除执行记录[。！!]?$/u.test(t))return {kind:'clear-journal'};
  if(/^查看搜索结果[。！!]?$/u.test(t))return {kind:'cached-search'};
  if(/^查看当前网页链接[。！!]?$/u.test(t))return {kind:'cached-links'};
  m=t.match(/^分析(?:当前|上次读取的)(文件|网页)(?:[：:]\s*(.{1,200}))?[。！!]?$/u);
  if(m)return {kind:'analyze-data',dataKind:m[1]==='文件'?'file':'web',question:m[2]||''};

  if(/^智能体能力[。！!]?$/u.test(t))return {kind:'help'};
  if(/^选择工作目录[。！!]?$/u.test(t))return {kind:'choose-root'};
  if(/^撤销工作目录[。！!]?$/u.test(t))return {kind:'revoke-root'};
  return null;
}
function parseModelPlan(text) {
  if(typeof text!=='string'||text.length>12000)return null;
  try {
    const raw=text.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,'').replace(/\s*\x60\x60\x60$/,'');
    const data=JSON.parse(raw);
    return data&&Array.isArray(data.steps)&&data.steps.length>0&&data.steps.length<=MAX_STEPS?data.steps:null;
  } catch{return null;}
}
function createPlanEngine({tools,now=Date.now,makeId,ttlMs=5*60*1000,observe=()=>{},checkpoint=()=>true}={}) {
  if(typeof makeId!=='function')throw new TypeError('makeId required');
  const catalog=new Map();
  for(const t of tools||[]){
    if(!t||!/^[-a-z]+$/.test(t.name)||catalog.has(t.name)||typeof t.validate!=='function'||typeof t.run!=='function'||typeof t.describe!=='function')throw new TypeError('invalid tool');
    catalog.set(t.name,Object.freeze({...t}));
  }
  let active=null,running=false;
  const revisableSources=new Set(['local','model','memory-model','memory-local','preset','adjusted']);
  const canRemove=()=>active?.state==='awaiting-confirmation'&&active.steps.length>1&&revisableSources.has(active.source)&&now()<active.expiresAt;
  const canResume=()=>{const last=active?.receipts?.at(-1);return !running&&active?.state==='stopped'&&!active.checkpointFailed&&last?.status==='failed'&&active.steps[last.index]?.permission==='read-only'&&active.steps.slice(last.index).every(s=>s.permission==='read-only');};
  const status=()=>active?clone({...active,state:active.state==='awaiting-confirmation'&&now()>=active.expiresAt?'expired':active.state,canRemoveStep:!!canRemove(),canResume:!!canResume()}):null;
  function propose(goal,calls,{source='local'}={}){
    if(running)return {ok:false,reason:'busy'};
    // Invalidate an earlier approval when the user makes a fresh proposal.
    active=null;
    if(typeof goal!=='string'||!goal.trim()||goal.length>1200||!Array.isArray(calls)||calls.length<1||calls.length>MAX_STEPS)return {ok:false,reason:'invalid-plan'};
    const steps=[];
    for(const [i,call] of calls.entries()){
      const tool=catalog.get(call?.tool);
      if(!tool)return {ok:false,reason:'unknown-tool',step:i+1};
      let args;
      try{args=tool.validate(call.args,{goal,source});}catch{return {ok:false,reason:'invalid-arguments',step:i+1};}
      if(!args||typeof args!=='object'||Array.isArray(args))return {ok:false,reason:'invalid-arguments',step:i+1};
      const rawLabel=tool.describe(args);if(typeof rawLabel!=='string'||rawLabel.length>1500)return {ok:false,reason:'invalid-description',step:i+1};const label=clean(rawLabel,1500);
      if(!label)return {ok:false,reason:'invalid-description',step:i+1};
      steps.push({tool:tool.name,args:clone(args),label,permission:tool.readOnly?'read-only':'action'});
    }
    active={id:String(makeId()),goal:clean(goal,500),source:clean(source,20),state:'awaiting-confirmation',createdAt:now(),expiresAt:now()+ttlMs,steps,receipts:[]};
    return {ok:true,plan:status()};
  }
  function removeStep(id,index){
    // A revision can only narrow an ordinary, unexecuted proposal. Preserve the
    // exact validated arguments, expiry and step order; never rebind authority.
    if(running||active?.state!=='awaiting-confirmation')return {ok:false,reason:'no-pending-plan'};
    if(id!==active.id)return {ok:false,reason:'wrong-plan'};
    if(now()>=active.expiresAt){active.state='expired';return {ok:false,reason:'expired',plan:status()};}
    if(!canRemove()||!Number.isInteger(index)||index<0||index>=active.steps.length)return {ok:false,reason:'not-revisable',plan:status()};
    const newId=String(makeId());if(!newId||newId===active.id)return {ok:false,reason:'id-conflict',plan:status()};
    const steps=active.steps.filter((_,i)=>i!==index);
    active={...active,id:newId,goal:'调整后的计划（保留 '+steps.length+' 步）',source:'adjusted',steps,receipts:[]};
    return {ok:true,plan:status()};
  }
  function cancel(){
    if(!active)return {ok:false,reason:'no-plan'};
    if(running)return {ok:false,reason:'running'};
    if(active.state!=='awaiting-confirmation')return {ok:false,reason:'not-pending'};
    active.state='cancelled';
    return {ok:true,plan:status()};
  }
  function resume(){
    if(running||active?.state!=='stopped')return {ok:false,reason:'not-stopped'};
    const last=active.receipts.at(-1),step=active.steps[last?.index];
    // Any uncertain/mutating operation might have happened; never replay it.
    if(!canResume())return {ok:false,reason:'unsafe-to-replay'};
    const remaining=active.steps.slice(last.index).map(s=>({tool:s.tool,args:s.args}));
    return propose(active.goal,remaining,{source:'resume'});
  }
  async function confirm(id,{signal}={}){
    if(running)return {ok:false,reason:'busy'};
    if(!active||active.state!=='awaiting-confirmation')return {ok:false,reason:'no-pending-plan'};
    if(id&&id!==active.id)return {ok:false,reason:'wrong-plan'};
    if(now()>=active.expiresAt){active.state='expired';return {ok:false,reason:'expired'};}
    if(signal?.aborted){active.state='cancelled';return {ok:false,reason:'aborted',plan:status()};}
    running=true;active.state='running';
    function emit(event){try{observe(event,status());}catch{}}
    function persist(){
      try{if(checkpoint(status())===true)return true;}catch{}
      active.checkpointFailed=true;active.state='stopped';return false;
    }
    function preflight(step){
      const handler=catalog.get(step.tool);
      if(!handler.preflight)return {ok:true};
      try{return handler.preflight(clone(step.args));}catch{return null;}
    }
    function blocked(i,step,check){
      const receipt={index:i,tool:step.tool,label:step.label,status:'blocked',message:clean(check?.message,MAX_REPLY)||'执行前权限检查未通过',attempts:0};
      active.receipts.push(receipt);active.state='stopped';return receipt;
    }
    function settled(){
      persist();running=false;emit({type:'plan-finish',state:active.state});
      return {ok:active.state==='completed',plan:status()};
    }
    try {
      // Check already-granted authority and selected-result tokens before any
      // action. Never run a tool or inspect external state in this phase.
      for(const [i,step] of active.steps.entries()){
        if(signal?.aborted){active.state='cancelled';break;}
        const check=preflight(step);
        if(check?.ok!==true){
          const receipt=blocked(i,step,check);
          emit({type:'preflight-blocked',index:i,receipt:clone(receipt)});break;
        }
      }
      if(active.state!=='running'){
        return settled();
      }
      for(const [i,step] of active.steps.entries()){
        if(signal?.aborted){active.state='cancelled';break;}
        const handler=catalog.get(step.tool);
        // Earlier asynchronous steps may have changed or invalidated the authority.
        const check=preflight(step);
        if(check?.ok!==true){const receipt=blocked(i,step,check);emit({type:'preflight-blocked',index:i,receipt:clone(receipt)});break;}
        // Never start the next step without a durable record of the exact remaining plan.
        if(!persist()){emit({type:'checkpoint-failed',index:i});break;}
        emit({type:'step-start',index:i});
        let outcome,attempts=0;
        do {
          attempts++;
          try{outcome=await handler.run(clone(step.args),{signal});}
          catch{outcome={status:'failed',message:'工具执行异常'};}
          if(signal?.aborted)break;
          // Only trusted read-only tools may request one safe retry.
        }while(handler.readOnly&&outcome?.status==='failed'&&outcome.retryable===true&&attempts<2);
        const reported=STATUSES.has(outcome?.status)?outcome.status:'failed';
        const receipt={index:i,tool:step.tool,label:step.label,status:signal?.aborted&&reported!=='completed'&&reported!=='dispatched'?'cancelled':reported,message:clean(outcome?.message,MAX_REPLY)||'未提供执行回执',attempts};
        active.receipts.push(receipt);
        if(signal?.aborted)active.state='cancelled';
        else if(receipt.status!=='completed')active.state=receipt.status==='cancelled'?'cancelled':'stopped';
        const durable=persist();emit({type:'step-finish',index:i,receipt:clone(receipt)});
        if(!durable||active.state!=='running')break;
      }
      if(active.state==='running')active.state=signal?.aborted?'cancelled':'completed';
      return settled();
    } finally {running=false;}
  }
  return Object.freeze({propose,confirm,cancel,resume,removeStep,status,list:()=>[...catalog.values()].map(({name,readOnly})=>({name,readOnly:!!readOnly}))});
}
function formatPlan(plan) {
  if(!plan)return '当前没有计划。';
  const labels={completed:'已完成',failed:'失败',blocked:'已阻止',dispatched:'已发出，未确认结果',cancelled:'已取消'};
  const lines=[ '计划 '+plan.id+'：'+plan.goal ];
  if(plan.state==='awaiting-confirmation'){
    plan.steps.forEach((s,i)=>lines.push((i+1)+'. '+s.label+(s.permission==='read-only'?'（只读）':'（执行）')));
    lines.push('确认后依次执行。输入「确认计划 '+plan.id+'」或「取消计划」。'+(plan.source==='adjusted'?'沿用原计划有效期。':'5 分钟内有效。'));
    if(plan.canRemoveStep)lines.push('可在确认前移除步骤（移除后必须重新确认）。');
  }else{
    plan.steps.forEach((s,i)=>{const r=plan.receipts.find(x=>x.index===i);lines.push((i+1)+'. '+s.label+'：'+(r?labels[r.status]+'；'+r.message:'未执行'));});
    if(plan.receipts.some(r=>r.status==='blocked'&&r.attempts===0))lines.push(plan.receipts.some(r=>r.attempts>0)?'后续步骤的权限已变化，已停止；之前确认完成的步骤不重复执行。':'执行前检查未通过，计划中的任何步骤均未执行。请重新授权或选择后创建新计划。');
    if(plan.checkpointFailed)lines.push('执行记录暂时无法保存，后续步骤已停止。以上已完成回执仍有效；请核对实际状态后新建计划。');
    if(plan.canResume)lines.push('可以继续未完成的只读步骤，仍需重新确认，不重复已完成动作。');
    lines.push(plan.state==='completed'?'计划已完成。':plan.state==='stopped'?'计划已停止，未确认或失败的步骤不会被当作完成。':plan.state==='cancelled'?'已停止后续执行；之前确认完成的动作未撤销，未确认动作请核对实际状态。':plan.state==='expired'?'计划已过期。':'计划正在执行。');
  }
  return lines.join('\n');
}
module.exports={MAX_STEPS,parsePlanControl,parseModelPlan,createPlanEngine,formatPlan};
