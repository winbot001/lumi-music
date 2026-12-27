'use strict';
const path=require('node:path'),fs=require('node:fs');
const LEGACY=['Lumi Music','lumi-music','Lumi Music 2.1','Lumi Music 2.1 Electron45 Eval','Lumi Music 2.1 Agent Lab','Lumi Music 2.1 Agent Lab Next','Lumi Music 2.1 Agent Tasks Lab','Lumi Music 2.1 Agent Proactive Lab','Lumi Music 2.1 Agent Interactive Lab','Lumi Music 2.1 Agent Workflow Lab','Lumi Music 2.1 Agent Acceptance Lab','Lumi Music 2.1 Agent Reliability Lab','Lumi Music 2.1 Agent Control Lab','Lumi Music 2.1 Agent Autonomy Lab','Lumi Music 2.1 Agent Continuity Lab','Lumi Music 2.1 Agent Continuity Lab Electron45 Eval','Lumi Music 2.1 Agent Safety Lab','Lumi Music 2.1 Agent Safety Lab Electron45 Eval','Lumi Music 2.1 Agent Decision Lab','Lumi Music 2.1 Agent Decision Lab Electron45 Eval','Lumi Music 2.1 Agent Observation Lab','Lumi Music 2.1 Agent Observation Lab Electron45 Eval','Lumi Music 2.1 Agent Observation Lab R2','Lumi Music 2.1 Agent Observation Lab R2 Electron45 Eval','Lumi Music 2.1 Agent Observation Lab R3','Lumi Music 2.1 Agent Observation Lab R3 Electron45 Eval','Lumi Music 2.1 Agent Observation Lab R4','Lumi Music 2.1 Agent Observation Lab R4 Electron45 Eval','Lumi Music 2.1 Agent Observation Lab R5','Lumi Music 2.1 Agent Observation Lab R5 Electron45 Eval','Lumi Music 2.1 Agent Observation Lab R6','Lumi Music 2.1 Agent Observation Lab R6 Electron45 Eval','Lumi Music 2.1 Agent Motion Lab','Lumi Music 2.1 Agent Motion Lab Electron45 Eval'];
function names(runtimeVersion){
 const runtime45=/^45\./.test(String(runtimeVersion));
 return {profileName:runtime45?'Lumi Music 2.1 Motion Studio 45':'Lumi Music 2.1 Motion Studio',otherName:runtime45?'Lumi Music 2.1 Motion Studio':'Lumi Music 2.1 Motion Studio 45'};
}
LEGACY.push('Lumi Music 2.1 Agent Performance Lab','Lumi Music 2.1 Agent Performance Lab Electron45 Eval');
function norm(p,platform,api){const x=api.resolve(p);return platform==='win32'?x.toLowerCase():x;}
function under(target,base,platform,api){
 const rel=api.relative(norm(base,platform,api),norm(target,platform,api));
 return rel===''||(!rel.startsWith('..'+api.sep)&&rel!=='..'&&!api.isAbsolute(rel));
}
function resolveProfile(appData,override,platform=process.platform,pathApi=path,runtimeVersion=''){
 if(typeof appData!=='string'||!appData||!pathApi.isAbsolute(appData))throw new TypeError('absolute appData required');
 const {profileName,otherName}=names(runtimeVersion);
 if(typeof override==='string'&&override.trim()&&!pathApi.isAbsolute(override))throw new Error('absolute profile override required');
 const root=typeof override==='string'&&override.trim()?pathApi.resolve(override):pathApi.join(appData,profileName);
 if(norm(root,platform,pathApi)===norm(pathApi.parse(root).root,platform,pathApi)||under(appData,root,platform,pathApi))throw new Error('profile must be a dedicated directory');
 for(const legacy of [...LEGACY,otherName])if(under(root,pathApi.join(appData,legacy),platform,pathApi))throw new Error('Agent Lab cannot use existing release profiles');
 return root;
}
// Resolve the nearest existing ancestor without scanning directories or reading
// user files. A dangling or unreadable reparse point fails closed.
function canonicalExistingAncestor(target,api,fsApi){
 let current=api.resolve(target),tail=[];
 for(;;){
  let stat;
  try{stat=fsApi.lstatSync(current);}
  catch(e){
   if(e.code!=='ENOENT')throw e;
   const parent=api.dirname(current);if(parent===current)throw new Error('profile ancestor unavailable');
   tail.unshift(api.basename(current));current=parent;continue;
  }
  if(!stat.isDirectory()&&!stat.isSymbolicLink())throw new Error('profile ancestor is not a directory');
  const resolved=fsApi.realpathSync(current);
  if(!fsApi.statSync(resolved).isDirectory())throw new Error('profile resolves to non-directory');
  return api.join(resolved,...tail);
 }
}
function assertIsolatedProfile(appData,root,platform=process.platform,pathApi=path,runtimeVersion='',fsApi=fs){
 const {otherName}=names(runtimeVersion);
 // Recheck the lexical constraints, then compare real targets including legacy
 // aliases. A junction from a new profile into an old one cannot bypass this.
 resolveProfile(appData,root,platform,pathApi,runtimeVersion);
 const base=canonicalExistingAncestor(appData,pathApi,fsApi),target=canonicalExistingAncestor(root,pathApi,fsApi);
 if(norm(target,platform,pathApi)===norm(pathApi.parse(target).root,platform,pathApi)||under(base,target,platform,pathApi))throw new Error('profile resolves to a broad directory');
 for(const legacy of [...LEGACY,otherName]){
  const old=canonicalExistingAncestor(pathApi.join(appData,legacy),pathApi,fsApi);
  if(under(target,old,platform,pathApi))throw new Error('profile resolves to existing release profile');
 }
 // Allow an OS-redirected AppData base, but reject a redirected child profile
 // or an explicit outside override that resolves somewhere different.
 const expected=under(root,appData,platform,pathApi)?pathApi.join(base,pathApi.relative(pathApi.resolve(appData),pathApi.resolve(root))):pathApi.resolve(root);
 if(norm(expected,platform,pathApi)!==norm(target,platform,pathApi))throw new Error('profile location redirected');
 return true;
}
module.exports={resolveProfile,assertIsolatedProfile,canonicalExistingAncestor};
