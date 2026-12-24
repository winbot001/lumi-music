'use strict';
// Change detection and notification delivery are intentionally separate.
// Persist a claim before requesting an OS notification; a crash may leave it
// unannounced but never replays the same notification. Unread remains until the
// user explicitly acknowledges it.
function normalizeAlertCounters(record){
 const count=Number.isInteger(record?.changeCount)&&record.changeCount>=0?Math.min(1000000,record.changeCount):0;
 const safe=n=>Number.isInteger(n)&&n>=0?Math.min(n,count):count;
 const seenCount=safe(record?.seenCount);return {changeCount:count,noticeCount:Math.max(seenCount,safe(record?.noticeCount)),seenCount};
}
function claimNotices(records,eligible,save){
 const pending=records.filter(r=>eligible(r)&&r.changeCount>r.noticeCount);
 if(!pending.length)return {count:0,tasks:0};
 const ids=new Set(pending.map(r=>r.id)),count=pending.reduce((sum,r)=>sum+r.changeCount-r.noticeCount,0);
 return save(records.map(r=>ids.has(r.id)?{...r,noticeCount:r.changeCount}:r))?{count,tasks:pending.length}:{count:0,tasks:0,failed:true};
}
function acknowledge(records,id,save){
 const record=records.find(r=>r.id===id);if(!record)return false;
 if(record.seenCount===record.changeCount&&record.noticeCount===record.changeCount)return true;
 return save(records.map(r=>r.id===id?{...r,seenCount:r.changeCount,noticeCount:r.changeCount}:r));
}
function flushWatchAlerts({allowed,web,file,metric,cap,scope,present}={}){
 if(!allowed)return {count:0,tasks:0,attempted:false};
 const w=web?.claimNotices()||{count:0,tasks:0},f=file?.claimNotices(scope)||{count:0,tasks:0};
 const m=metric?.claimNotices()||{count:0,tasks:0};const c=cap?.claimNotices()||{count:0,tasks:0};const count=w.count+f.count+m.count+c.count,tasks=w.tasks+f.tasks+m.tasks+c.tasks;
 if(!count)return {count:0,tasks:0,attempted:false};
 let shown=false;try{shown=present({count,tasks})?.shown===true;}catch{}
 return {count,tasks,attempted:true,shown};
}
module.exports={normalizeAlertCounters,claimNotices,acknowledge,flushWatchAlerts};