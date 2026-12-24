'use strict';
// The timestamp is when the app last verified content, not when it changed.
// Failures never replace a known hash and never synthesize a missed poll.
function normalizeCheckState(r){
 const known=Number.isFinite(r?.lastSuccessAt)?r.lastSuccessAt:['baseline','changed','unchanged'].includes(r?.lastOutcome)&&Number.isFinite(r?.checkedAt)?r.checkedAt:null;
 return {lastSuccessAt:known,failureCount:Number.isInteger(r?.failureCount)&&r.failureCount>=0?Math.min(20,r.failureCount):0};
}
function finishCheck(r,hash,now,{intervalMs=null}={}){
 const valid=typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash),changed=valid&&r.lastHash!==null&&hash!==r.lastHash;
 const failureCount=valid?0:Math.min(20,(r.failureCount||0)+1);
 // Retry no sooner than the user-approved cadence. For repeating interval
 // checks, back off after successive failures; daily schedules keep calendar time.
 const retryAt=!valid&&Number.isFinite(intervalMs)&&intervalMs>0?Math.max(r.nextAt,now+Math.min(Math.max(intervalMs,86400000),intervalMs*2**Math.min(10,failureCount-1))):r.nextAt;
 return {changed,patch:{lastOutcome:!valid?'failed':!r.lastHash?'baseline':changed?'changed':'unchanged',lastHash:valid?hash:r.lastHash,changedAt:changed?now:r.changedAt,changeCount:changed?Math.min(1000000,r.changeCount+1):r.changeCount,lastSuccessAt:valid?now:r.lastSuccessAt,failureCount,nextAt:retryAt}};
}
module.exports={normalizeCheckState,finishCheck};